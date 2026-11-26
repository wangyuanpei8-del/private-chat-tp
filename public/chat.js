const $ = selector => document.querySelector(selector);
const status = $('#status');
const form = $('#composer');
const draft = $('#draft');
const sendButton = $('#send');
const errorBox = $('#error');
const count = $('#count');
const panel = $('#conversation');
const list = $('#messages');
const empty = $('#empty');
const emptyTitle = $('#empty-title');
const emptyDetail = $('#empty-detail');
const retry = $('#retry');
const setupHint = $('#setup-hint');
const jump = $('#jump');
const veil = $('#veil');

const APP_TITLE = '皮臀之间';
const MAX_CHARS = 4000;
const POLL_FOCUSED = 2500;
const POLL_VISIBLE = 6000;
const POLL_HIDDEN = 30000;
const MINUTE = 60000;
const HOUR = 60 * MINUTE;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const fromBase64 = value => Uint8Array.from(atob(value), char => char.charCodeAt(0));
const toBase64 = bytes => btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''));
const fromBase64Url = value => fromBase64(value.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - value.length % 4) % 4));
const randomHex = size => Array.from(crypto.getRandomValues(new Uint8Array(size)), byte => byte.toString(16).padStart(2, '0')).join('');
// Bound into every ciphertext, so the server cannot move a message to the other person or another id.
const additionalData = (id, sender) => encoder.encode('chat-v1|' + sender + '|' + id);

function setStatus(text, state) {
  status.textContent = text;
  status.dataset.state = state;
}

function showEmpty(title, detail = '') {
  emptyTitle.textContent = title;
  emptyDetail.textContent = detail;
}

const link = /^#([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/.exec(location.hash);
window.addEventListener('hashchange', () => location.reload());

if (!window.isSecureContext || !crypto.subtle) {
  setStatus('无法打开', 'error');
  showEmpty('需要 HTTPS 和较新的浏览器', '请用最新版 Chrome、Safari、Edge 或 Firefox 打开 https:// 开头的完整链接。');
} else if (!link) {
  setStatus('等待专用链接', 'idle');
  showEmpty('这是一个私人聊天室', location.hash
    ? '链接好像不完整。请重新复制分配给你的链接，# 后面的所有字符都要带上。'
    : '请打开分配给你的完整链接（包括 # 后面的部分）。');
} else {
  start(link[1], link[2]).catch(() => {
    setStatus('无法打开', 'error');
    showEmpty('链接里的密钥无法使用', '请检查专用链接是否完整复制。');
  });
}

async function start(token, encodedKey) {
  const key = await crypto.subtle.importKey('raw', fromBase64Url(encodedKey), 'AES-GCM', false, ['encrypt', 'decrypt']);

  /** id -> { id, sender, sentAt, readAt, expiresAt, state: 'sent' | 'pending' | 'failed', element, bubble, meta, body } */
  const rows = new Map();
  let role;
  let clockOffset = 0;
  let newestSentAt = 0;
  let needFull = true;
  let authorized = true;
  let loading = false;
  let pollAgain = false;
  let pollTimer;
  let tickTimer;
  let failures = 0;
  let orderDirty = false;

  const now = () => Date.now() + clockOffset;
  const focused = () => document.visibilityState === 'visible' && document.hasFocus();
  const atBottom = () => panel.scrollHeight - panel.scrollTop - panel.clientHeight < 80;

  async function api(path, body) {
    const response = await fetch(path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body && JSON.stringify(body),
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(8000),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const failure = new Error(data?.error || (response.status >= 500 ? '服务器暂时出错' : '连接失败'));
      failure.status = response.status;
      failure.data = data;
      throw failure;
    }
    return data;
  }

  // ---------- rendering ----------

  function formatTime(ms) {
    return new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  }

  function dayLabel(ms) {
    const date = new Date(ms);
    const today = new Date(now());
    const startOf = d => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const days = Math.round((startOf(today) - startOf(date)) / (24 * HOUR));
    if (days === 0) return '今天';
    if (days === 1) return '昨天';
    return date.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' });
  }

  function remaining(ms) {
    const left = ms - now();
    if (left <= MINUTE) return '即将消失';
    if (left < HOUR) return '剩 ' + Math.ceil(left / MINUTE) + ' 分钟';
    return '剩 ' + Math.ceil(left / HOUR) + ' 小时';
  }

  function updateMeta(row) {
    const mine = row.sender === role;
    const armed = row.armedUntil > Date.now();
    const signature = [row.state, row.readAt, remaining(row.expiresAt), armed, role].join('|');
    if (row.signature === signature) return;
    row.signature = signature;
    const parts = [];
    const time = document.createElement('span');
    time.textContent = formatTime(row.sentAt);
    time.title = new Date(row.sentAt).toLocaleString('zh-CN');
    parts.push(time);
    const add = (text, className) => {
      const span = document.createElement('span');
      span.textContent = text;
      if (className) span.className = className;
      parts.push(span);
    };
    if (row.state === 'pending') add('发送中…');
    else if (row.state === 'failed') {
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'link danger';
      retry.textContent = '发送失败，点此重试';
      retry.addEventListener('click', () => deliver(row));
      parts.push(retry);
    } else {
      if (mine) add(row.readAt === null ? '未读' : '已读', row.readAt === null ? 'unread' : 'read');
      add(remaining(row.expiresAt), 'ttl');
      if (mine && row.state === 'sent') {
        const recall = document.createElement('button');
        recall.type = 'button';
        recall.className = 'link';
        recall.textContent = armed ? '确认撤回？' : '撤回';
        recall.addEventListener('click', () => takeBack(row, recall));
        parts.push(recall);
      }
    }
    row.meta.replaceChildren(...parts.flatMap((part, i) => i ? [document.createTextNode(' · '), part] : [part]));
  }

  function createRow(message, text, undecryptable = false) {
    const element = document.createElement('li');
    element.dataset.mine = String(message.sender === role);
    const bubble = document.createElement('p');
    bubble.className = 'bubble' + (undecryptable ? ' broken' : '');
    bubble.textContent = text;
    const meta = document.createElement('small');
    element.append(bubble, meta);
    const row = { state: 'sent', ...message, element, bubble, meta };
    rows.set(message.id, row);
    orderDirty = true;
    return row;
  }

  function removeRow(id) {
    const row = rows.get(id);
    if (!row) return;
    row.element.remove();
    rows.delete(id);
    orderDirty = true;
  }

  function sortedRows() {
    // Messages the server has confirmed come first, in server order. Local
    // pending or failed sends follow in the order they were written.
    return [...rows.values()].sort((a, b) =>
      (a.state === 'sent' ? 0 : 1) - (b.state === 'sent' ? 0 : 1) || a.sentAt - b.sentAt);
  }

  function layout() {
    if (!orderDirty) return;
    orderDirty = false;
    const nodes = [];
    let lastDay = '';
    for (const row of sortedRows()) {
      const day = dayLabel(row.sentAt);
      if (day !== lastDay) {
        const divider = document.createElement('li');
        divider.className = 'day';
        divider.setAttribute('role', 'separator');
        divider.textContent = day;
        nodes.push(divider);
        lastDay = day;
      }
      nodes.push(row.element);
    }
    list.replaceChildren(...nodes);
  }

  function refresh() {
    layout();
    for (const row of rows.values()) updateMeta(row);
    empty.hidden = rows.size > 0;
    if (!rows.size && authorized) showEmpty('这里暂时没有消息', '消息在浏览器里加密后才发出，对方读后 3 小时自动消失。');
    updateTitle();
    updateVeil();
  }

  function updateTitle() {
    const unread = [...rows.values()].filter(row => row.sender !== role && row.readAt === null).length;
    document.title = unread ? `(${unread}) ${APP_TITLE}` : APP_TITLE;
  }

  function updateVeil() {
    veil.hidden = focused() || !rows.size;
    document.body.classList.toggle('veiled', !veil.hidden);
  }

  function tick() {
    clearTimeout(tickTimer);
    const current = now();
    for (const [id, row] of rows) if (row.state === 'sent' && row.expiresAt <= current) removeRow(id);
    refresh();
    let next = current + 30000;
    for (const row of rows.values()) if (row.state === 'sent') next = Math.min(next, row.expiresAt);
    tickTimer = setTimeout(tick, Math.max(500, next - current));
  }

  // ---------- syncing ----------

  async function decrypt(message) {
    const bytes = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64(message.iv), additionalData: additionalData(message.id, message.sender) },
      key, fromBase64(message.ciphertext),
    );
    return decoder.decode(bytes);
  }

  async function merge(messages, serverNow) {
    const wasAtBottom = atBottom();
    let arrivedFromOther = false;
    const onServer = new Set(messages.map(message => message.id));
    for (const [id, row] of rows) {
      // A message sent while this poll was in flight is not in the list yet; keep it.
      if (row.state === 'sent' && row.sentAt <= serverNow && !onServer.has(id)) removeRow(id);
    }
    for (const message of messages) {
      if (message.expiresAt <= now()) continue;
      const row = rows.get(message.id);
      if (row) {
        Object.assign(row, { readAt: message.readAt, expiresAt: message.expiresAt, sentAt: message.sentAt });
        if (row.state !== 'sent') { row.state = 'sent'; orderDirty = true; }
        continue;
      }
      if (message.ciphertext == null) {
        needFull = true;
        continue;
      }
      try {
        createRow(message, await decrypt(message));
      } catch {
        createRow(message, '这条消息无法解密。它可能是用另一对链接发出的。', true);
      }
      if (message.sender !== role) arrivedFromOther = true;
    }
    newestSentAt = Math.max(0, ...[...rows.values()].filter(row => row.state === 'sent').map(row => row.sentAt));
    tick();
    if (wasAtBottom) panel.scrollTop = panel.scrollHeight;
    else if (arrivedFromOther) jump.hidden = false;
  }

  function visibleUnread() {
    const clip = panel.getBoundingClientRect();
    return [...rows.values()].filter(row => {
      if (row.sender === role || row.readAt !== null || row.state !== 'sent') return false;
      const rect = row.bubble.getBoundingClientRect();
      return Math.min(rect.bottom, clip.bottom) - Math.max(rect.top, clip.top) >= Math.min(20, rect.height);
    }).slice(0, 200).map(row => row.id);
  }

  async function sendReceipts() {
    if (!focused() || !authorized) return;
    const ids = visibleUnread();
    if (!ids.length) return;
    const { receipts } = await api('/api/read', { ids });
    for (const id of ids) {
      const row = rows.get(id);
      if (!row) continue;
      if (receipts[id]) Object.assign(row, receipts[id]);
      else removeRow(id);
    }
    tick();
  }

  function schedule(delay) {
    clearTimeout(pollTimer);
    if (!authorized || !navigator.onLine) return;
    if (delay === undefined) {
      delay = focused() ? POLL_FOCUSED : document.visibilityState === 'visible' ? POLL_VISIBLE : POLL_HIDDEN;
      if (failures) delay = Math.min(30000, 1000 * 2 ** failures);
    }
    pollTimer = setTimeout(poll, delay);
  }

  async function poll() {
    if (!authorized) return;
    if (loading) { pollAgain = true; return; }
    clearTimeout(pollTimer);
    loading = true;
    try {
      const before = Date.now();
      const since = needFull ? 0 : newestSentAt;
      needFull = false;
      const state = await api('/api/messages?since=' + since);
      clockOffset = state.now - (before + Date.now()) / 2;
      const firstLoad = role === undefined;
      role = state.role;
      failures = 0;
      setStatus(role === 0 ? '已连接 · 主入口' : '已连接 · 来宾入口', 'ok');
      if (firstLoad) {
        form.hidden = false;
        if (matchMedia('(pointer: fine)').matches) draft.focus();
      }
      errorBox.hidden = true;
      await merge(state.messages, state.now);
      if (needFull) pollAgain = true;
      await sendReceipts();
    } catch (failure) {
      if (failure.status === 401) {
        lockOut(failure.data);
      } else {
        failures += 1;
        setStatus(navigator.onLine ? '连接中断 · 正在重试' : '离线', 'warn');
      }
    } finally {
      loading = false;
      if (pollAgain) { pollAgain = false; schedule(0); } else schedule();
    }
  }

  // ---------- 401: explain why ----------

  function lockOut(data) {
    authorized = false;
    clearTimeout(pollTimer);
    for (const id of [...rows.keys()]) removeRow(id);
    refresh();
    form.hidden = true;
    setStatus('入口无效', 'error');
    empty.hidden = false;
    if (data?.reason === 'not_set_up') {
      showEmpty('聊天室还没有设置', '');
      setupHint.hidden = false;
    } else {
      showEmpty('这条链接已失效', '可能是复制时少了字符，或者链接已经被更换过。请向对方要最新的链接。');
    }
    retry.hidden = false;
  }

  retry.addEventListener('click', () => {
    retry.hidden = true;
    setupHint.hidden = true;
    authorized = true;
    needFull = true;
    setStatus('正在检查…', 'idle');
    showEmpty('正在检查…');
    poll();
  });

  // ---------- sending ----------

  async function deliver(row) {
    row.state = 'pending';
    updateMeta(row);
    try {
      const { message } = await api('/api/messages', row.body);
      Object.assign(row, message, { state: 'sent' });
      orderDirty = true;
      newestSentAt = Math.max(newestSentAt, row.sentAt);
      tick();
    } catch (failure) {
      if (failure.status === 401) return lockOut(failure.data);
      row.state = 'failed';
      updateMeta(row);
      errorBox.textContent = failure.message + '。消息还在，可以点「重试」。';
      errorBox.hidden = false;
    }
  }

  async function takeBack(row, button) {
    if (!(row.armedUntil > Date.now())) {
      row.armedUntil = Date.now() + 4000;
      updateMeta(row);
      setTimeout(() => updateMeta(row), 4100);
      return;
    }
    button.disabled = true;
    try {
      await api('/api/delete', { id: row.id });
      removeRow(row.id);
      refresh();
    } catch (failure) {
      if (failure.status === 401) return lockOut(failure.data);
      errorBox.textContent = '撤回失败：' + failure.message;
      errorBox.hidden = false;
      button.disabled = false;
    }
  }

  async function submit() {
    const content = draft.value.trim();
    if (!content || role === undefined) return;
    if (content.length > MAX_CHARS) {
      errorBox.textContent = `一条消息最多 ${MAX_CHARS} 个字。`;
      errorBox.hidden = false;
      return;
    }
    errorBox.hidden = true;
    const id = randomHex(16);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encrypted = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: additionalData(id, role) }, key, encoder.encode(content));
    const body = { id, iv: toBase64(iv), ciphertext: toBase64(new Uint8Array(encrypted)) };
    const row = createRow({ id, sender: role, sentAt: now(), readAt: null, expiresAt: Infinity }, content);
    row.state = 'pending';
    row.body = body;
    draft.value = '';
    resizeDraft();
    refresh();
    panel.scrollTop = panel.scrollHeight;
    jump.hidden = true;
    await deliver(row);
  }

  function resizeDraft() {
    draft.style.height = 'auto';
    draft.style.height = draft.scrollHeight + 2 + 'px';
    const length = draft.value.length;
    count.textContent = length > MAX_CHARS - 500 ? `${length}/${MAX_CHARS} · ` : '';
    sendButton.disabled = !draft.value.trim();
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    submit();
  });
  draft.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      submit();
    }
  });
  draft.addEventListener('input', resizeDraft);
  resizeDraft();

  // ---------- page lifecycle ----------

  const onAttention = () => {
    updateVeil();
    if (!authorized) return;
    schedule(0);
  };
  window.addEventListener('focus', onAttention);
  window.addEventListener('blur', updateVeil);
  window.addEventListener('pageshow', onAttention);
  document.addEventListener('visibilitychange', onAttention);
  window.addEventListener('online', onAttention);
  window.addEventListener('offline', () => {
    clearTimeout(pollTimer);
    setStatus('离线', 'warn');
  });
  veil.addEventListener('pointerdown', () => { window.focus(); draft.focus({ preventScroll: true }); });
  let receiptTimer;
  panel.addEventListener('scroll', () => {
    if (atBottom()) jump.hidden = true;
    clearTimeout(receiptTimer);
    receiptTimer = setTimeout(() => sendReceipts().catch(() => {}), 400);
  }, { passive: true });
  jump.addEventListener('click', () => {
    panel.scrollTo({ top: panel.scrollHeight, behavior: 'smooth' });
    jump.hidden = true;
  });

  setStatus('正在连接…', 'idle');
  await poll();
}
