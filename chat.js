import {
  LINK_PATTERN, DEFAULT_TITLE, decodeName, HOUR, repoFromLocation, makeApi, importKey, encrypt, decrypt, formatBody, parseBody, expiresAt,
} from './common.js';

const $ = selector => document.querySelector(selector);
const status = $('#status');
const form = $('#composer');
const draft = $('#draft');
const sendButton = $('#send');
const errorBox = $('#error');
const panel = $('#conversation');
const list = $('#messages');
const empty = $('#empty');
const emptyTitle = $('#empty-title');
const emptyDetail = $('#empty-detail');
const veil = $('#veil');

const link = LINK_PATTERN.exec(location.hash);
const APP_TITLE = (link?.[5] && decodeName(link[5])) || DEFAULT_TITLE;
const MINUTE = 60 * 1000;
const POLL_FOCUSED = 3000;
const POLL_VISIBLE = 10000;
const POLL_HIDDEN = 60000;

function setStatus(text, state) {
  status.textContent = text;
  status.dataset.state = state;
}

function showEmpty(title, detail = '') {
  emptyTitle.textContent = title;
  emptyDetail.textContent = detail;
  empty.hidden = false;
}

window.addEventListener('hashchange', () => location.reload());
const repo = repoFromLocation();

if (!window.isSecureContext || !crypto.subtle) {
  setStatus('无法打开', 'error');
  showEmpty('需要 HTTPS 和较新的浏览器', '请用最新版 Chrome、Safari、Edge 或微信内置浏览器打开 https:// 开头的完整链接。');
} else if (!repo) {
  setStatus('无法打开', 'error');
  showEmpty('网页地址不对', '请通过 GitHub Pages 的地址打开（https://用户名.github.io/仓库名/）。');
} else if (!link) {
  setStatus('等待专用链接', 'idle');
  showEmpty(location.hash ? '链接不完整' : DEFAULT_TITLE, location.hash ? '请重新复制完整的链接，# 后面的所有字符都要带上。' : '');
} else {
  document.title = APP_TITLE;
  $('#name').textContent = APP_TITLE;
  $('#tagline').hidden = false;
  start(...link.slice(1, 5)).catch(() => {
    setStatus('无法打开', 'error');
    showEmpty('链接里的密钥无法使用', '请检查专用链接是否完整复制。');
  });
}

async function start(role, issue, token, encodedKey) {
  const key = await importKey(encodedKey);
  const api = makeApi(token);
  const base = `/repos/${repo}/issues`;

  /** id -> { id, from, text, broken, sentAt, read, readAt, expiresAt, cipher } */
  const messages = new Map();
  const decrypted = new Map(); // comment id -> text (or null if it failed)
  const deleting = new Set();
  const marking = new Set();
  let etag = null;
  let clockOffset = 0; // server time minus local time, learned from our own writes
  let pollTimer;
  let busy = false;
  let failures = 0;
  let renderedSignature = '';
  let armed = null; // id of a message whose 撤回 was tapped once

  const now = () => Date.now() + clockOffset;
  const focused = () => document.visibilityState === 'visible' && document.hasFocus();
  const atBottom = () => panel.scrollHeight - panel.scrollTop - panel.clientHeight < 80;

  function learnClock(isoTime, sentAt) {
    const server = Date.parse(isoTime);
    if (!Number.isNaN(server) && Date.now() - sentAt < 5000) clockOffset = server - Date.now();
  }

  // ---------- loading ----------

  async function fetchComments() {
    const all = [];
    for (let page = 1; ; page++) {
      const headers = page === 1 && etag ? { 'If-None-Match': etag } : {};
      const result = await api('GET', `${base}/${issue}/comments?per_page=100&page=${page}`, null, headers);
      if (result.status === 304) return null;
      if (page === 1) etag = result.headers.get('ETag');
      all.push(...result.data);
      if (result.data.length < 100) break;
    }
    if (all.length >= 100) etag = null; // a new comment lands on the last page; page 1's ETag would not change
    return all;
  }

  async function ingest(comments) {
    const seen = new Set();
    for (const comment of comments) {
      const parsed = parseBody(comment.body);
      if (!parsed) continue;
      const { meta, cipher } = parsed;
      seen.add(comment.id);
      const expiry = expiresAt(comment, meta);
      if (expiry <= now()) {
        remove(comment.id, true);
        continue;
      }
      if (!decrypted.has(comment.id)) {
        decrypted.set(comment.id, await decrypt(key, meta.f, cipher).catch(() => null));
      }
      const text = decrypted.get(comment.id);
      messages.set(comment.id, {
        id: comment.id,
        from: meta.f,
        text,
        broken: text === null,
        cipher,
        sentAt: Date.parse(comment.created_at),
        read: Boolean(meta.r),
        readAt: meta.r ? Date.parse(comment.updated_at) : null,
        expiresAt: expiry,
      });
    }
    for (const id of messages.keys()) if (!seen.has(id)) messages.delete(id);
  }

  function remove(id, quiet) {
    messages.delete(id);
    if (deleting.has(id)) return;
    deleting.add(id);
    api('DELETE', `${base}/comments/${id}`).catch(error => {
      if (error.status !== 404 && !quiet) showError('删除失败，请稍后再试');
    }).finally(() => deleting.delete(id));
  }

  async function poll() {
    clearTimeout(pollTimer);
    if (busy) return;
    busy = true;
    try {
      const comments = await fetchComments();
      if (comments) await ingest(comments);
      sweep();
      failures = 0;
      setStatus('已连接', 'ok');
      render();
      markRead();
    } catch (error) {
      failures++;
      if (error.status === 401) {
        setStatus('令牌失效', 'error');
        showEmpty('GitHub 令牌已失效或被删除', '请让管理者在 setup 页面生成新链接。');
        form.hidden = true;
        return;
      }
      if (error.status === 404 || error.status === 403 && !/rate limit/i.test(error.message)) {
        setStatus('无法打开', 'error');
        showEmpty('找不到聊天，或令牌没有权限', '请让管理者检查令牌权限（Issues 读写），或重新生成链接。');
        form.hidden = true;
        return;
      }
      setStatus(failures > 2 ? '连接中断，重试中' : '正在连接', 'warn');
    } finally {
      busy = false;
    }
    schedule();
  }

  function schedule() {
    clearTimeout(pollTimer);
    const delay = focused() ? POLL_FOCUSED : document.visibilityState === 'visible' ? POLL_VISIBLE : POLL_HIDDEN;
    pollTimer = setTimeout(poll, failures ? Math.min(delay * 2 ** failures, 60000) : delay);
  }

  // Drop anything that expired since the last fetch.
  function sweep() {
    for (const message of messages.values()) if (message.expiresAt <= now()) remove(message.id, true);
  }

  // ---------- read receipts ----------

  function markRead() {
    if (!focused() || !veil.hidden) return;
    for (const message of messages.values()) {
      if (message.from === role || message.read || message.broken || marking.has(message.id)) continue;
      marking.add(message.id);
      const startedAt = Date.now();
      api('PATCH', `${base}/comments/${message.id}`, { body: formatBody({ f: message.from, r: 1 }, message.cipher) })
        .then(({ data }) => {
          learnClock(data.updated_at, startedAt);
          message.read = true;
          message.readAt = Date.parse(data.updated_at);
          message.expiresAt = expiresAt(data, { r: 1 });
          etag = null;
          render();
        })
        .catch(() => {})
        .finally(() => marking.delete(message.id));
    }
  }

  // ---------- rendering ----------

  const timeOf = ms => new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });

  function dayOf(ms) {
    const date = new Date(ms);
    const startOf = d => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const days = Math.round((startOf(new Date()) - startOf(date)) / (24 * HOUR));
    if (days === 0) return '今天';
    if (days === 1) return '昨天';
    return date.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' });
  }

  function remaining(ms) {
    const left = ms - now();
    if (left <= MINUTE) return '即将消失';
    if (left < HOUR) return Math.ceil(left / MINUTE) + ' 分钟后消失';
    return Math.ceil(left / HOUR) + ' 小时后消失';
  }

  function render(force) {
    const sorted = [...messages.values()].sort((x, y) => x.sentAt - y.sentAt || x.id - y.id);
    const signature = JSON.stringify(sorted.map(m => [m.id, m.read, remaining(m.expiresAt)])) + armed;
    const unread = sorted.filter(m => m.from !== role && !m.read).length;
    document.title = unread && !focused() ? `(${unread}) ${APP_TITLE}` : APP_TITLE;
    updateVeil();
    if (!force && signature === renderedSignature) return;
    renderedSignature = signature;

    const stick = atBottom();
    list.replaceChildren();
    let lastDay = '';
    for (const message of sorted) {
      const day = dayOf(message.sentAt);
      if (day !== lastDay) {
        lastDay = day;
        const divider = document.createElement('li');
        divider.className = 'day';
        divider.textContent = day;
        list.append(divider);
      }
      const mine = message.from === role;
      const item = document.createElement('li');
      item.dataset.mine = mine;
      const bubble = document.createElement('p');
      bubble.className = 'bubble' + (message.broken ? ' broken' : '');
      bubble.textContent = message.broken ? '（无法解密这条消息）' : message.text;
      const meta = document.createElement('small');
      const parts = [timeOf(message.sentAt)];
      if (mine) parts.push(message.read ? '对方已读' : '未读');
      meta.textContent = parts.join(' · ') + ' · ';
      const ttl = document.createElement('span');
      ttl.className = 'ttl';
      ttl.textContent = remaining(message.expiresAt);
      meta.append(ttl);
      if (mine) {
        const recall = document.createElement('button');
        recall.type = 'button';
        recall.className = 'link' + (armed === message.id ? ' danger' : '');
        recall.textContent = armed === message.id ? '确定撤回？' : '撤回';
        recall.addEventListener('click', () => {
          if (armed !== message.id) {
            armed = message.id;
            render(true);
            setTimeout(() => { if (armed === message.id) { armed = null; render(true); } }, 4000);
            return;
          }
          armed = null;
          etag = null;
          remove(message.id);
          render(true);
        });
        meta.append(' · ', recall);
      }
      item.append(bubble, meta);
      list.append(item);
    }
    empty.hidden = sorted.length > 0;
    if (!sorted.length) showEmpty('这里暂时没有消息', '已读消息 3 小时后自动删除，未读消息 24 小时后自动删除。');
    if (stick) panel.scrollTop = panel.scrollHeight;
  }

  function updateVeil() {
    veil.hidden = focused() || !messages.size;
    document.body.classList.toggle('veiled', !veil.hidden);
  }

  // ---------- sending ----------

  function showError(text) {
    errorBox.textContent = text;
    errorBox.hidden = !text;
  }

  async function send() {
    const text = draft.value.trim();
    if (!text || sendButton.disabled) return;
    sendButton.disabled = true;
    showError('');
    try {
      const cipher = await encrypt(key, role, text);
      const startedAt = Date.now();
      const { data } = await api('POST', `${base}/${issue}/comments`, { body: formatBody({ f: role }, cipher) });
      learnClock(data.created_at, startedAt);
      decrypted.set(data.id, text);
      messages.set(data.id, {
        id: data.id, from: role, text, broken: false, cipher,
        sentAt: Date.parse(data.created_at), read: false, readAt: null, expiresAt: expiresAt(data, {}),
      });
      etag = null;
      draft.value = '';
      resize();
      panel.scrollTop = panel.scrollHeight;
      render(true);
      panel.scrollTop = panel.scrollHeight;
    } catch (error) {
      showError(error.status === 403 || error.status === 429 ? '发送太频繁，请稍等一下再发' : '发送失败，请检查网络后重试');
    } finally {
      sendButton.disabled = false;
      draft.focus({ preventScroll: true });
    }
  }

  function resize() {
    draft.style.height = 'auto';
    draft.style.height = draft.scrollHeight + 2 + 'px';
  }

  form.addEventListener('submit', event => { event.preventDefault(); send(); });
  draft.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && !matchMedia('(pointer: coarse)').matches) {
      event.preventDefault();
      send();
    }
  });
  draft.addEventListener('input', resize);

  // ---------- attention ----------

  function onAttention() {
    updateVeil();
    render();
    if (focused()) poll();
    else schedule();
  }
  window.addEventListener('focus', onAttention);
  window.addEventListener('blur', onAttention);
  document.addEventListener('visibilitychange', onAttention);
  veil.addEventListener('pointerdown', () => { window.focus(); draft.focus({ preventScroll: true }); setTimeout(onAttention, 50); });
  setInterval(() => { sweep(); render(); }, 30000);

  form.hidden = false;
  setStatus('正在连接', 'warn');
  await poll();
  panel.scrollTop = panel.scrollHeight;
}
