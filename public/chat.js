const status = document.querySelector('#status');
const form = document.querySelector('#composer');
const draft = document.querySelector('#draft');
const send = document.querySelector('#send');
const error = document.querySelector('#error');
const panel = document.querySelector('#conversation');
const list = document.querySelector('#messages');
const empty = document.querySelector('#empty');

const link = /^#([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/.exec(location.hash);
if (!link || !window.isSecureContext || !crypto.subtle) {
  status.textContent = '等待专用链接';
  empty.textContent = '请使用分配给你的完整 HTTPS 入口。';
} else {
  start(link[1], link[2]).catch(() => {
    status.textContent = '无法打开';
    empty.textContent = '请检查专用链接是否完整。';
  });
}

async function start(token, encodedKey) {
  const decode = value => Uint8Array.from(atob(value), char => char.charCodeAt(0));
  const encode = bytes => btoa(String.fromCharCode(...bytes));
  const key = await crypto.subtle.importKey(
    'raw', decode(encodedKey.replaceAll('-', '+').replaceAll('_', '/') + '='),
    'AES-GCM', false, ['encrypt', 'decrypt'],
  );
  const encoder = new TextEncoder();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const authenticatedData = (id, role) => encoder.encode('chat-v1|' + role + '|' + id);
  const visible = () => document.visibilityState === 'visible' && document.hasFocus();
  const rows = new Map();
  let role;
  let clockOffset = 0;
  let pollTimer;
  let expirationTimer;
  let loading = false;
  let authorized = true;
  let activeView = 0;
  let pending;

  async function api(path, body) {
    const response = await fetch(path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(4200),
    });
    if (!response.ok) {
      const failure = new Error((await response.json().catch(() => null))?.error || '连接失败');
      failure.status = response.status;
      throw failure;
    }
    return response.json();
  }

  function remove(id) {
    rows.get(id).element.remove();
    rows.delete(id);
  }

  function clear() {
    clearTimeout(expirationTimer);
    for (const id of rows.keys()) remove(id);
    empty.hidden = false;
  }

  function expire() {
    clearTimeout(expirationTimer);
    const now = Date.now() + clockOffset;
    let next = Infinity;
    for (const [id, row] of rows) {
      if (row.expiresAt <= now) remove(id);
      else next = Math.min(next, row.expiresAt);
    }
    empty.hidden = rows.size > 0;
    if (Number.isFinite(next)) expirationTimer = setTimeout(expire, Math.max(1, next - now));
  }

  function setReceipt(row, receipt) {
    row.readAt = receipt.readAt;
    row.expiresAt = receipt.expiresAt;
    const time = new Date(row.sentAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    row.meta.textContent = time + (row.sender !== role ? '' : row.readAt === null ? ' · 未读' : ' · 已读');
  }

  async function render(messages, generation) {
    const atBottom = panel.scrollHeight - panel.scrollTop - panel.clientHeight < 60;
    const returned = new Set(messages.map(message => message.id));
    for (const id of rows.keys()) if (!returned.has(id)) remove(id);
    for (const message of messages) {
      if (message.expiresAt <= Date.now() + clockOffset) continue;
      let row = rows.get(message.id);
      if (!row) {
        let text;
        try {
          const bytes = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: decode(message.iv), additionalData: authenticatedData(message.id, message.sender) },
            key, decode(message.ciphertext),
          );
          text = decoder.decode(bytes);
        } catch {
          continue;
        }
        if (generation !== activeView || !visible()) return;
        const element = document.createElement('li');
        element.dataset.mine = String(message.sender === role);
        const bubble = document.createElement('p');
        bubble.className = 'bubble';
        bubble.textContent = text;
        const meta = document.createElement('small');
        element.append(bubble, meta);
        list.append(element);
        row = { ...message, element, bubble, meta };
        rows.set(message.id, row);
      }
      setReceipt(row, message);
    }
    empty.textContent = messages.length && !rows.size ? '无法解密消息，请核对专用链接。' : '这里暂时没有消息';
    expire();
    if (atBottom) panel.scrollTop = panel.scrollHeight;
  }

  function visibleUnread() {
    const clip = panel.getBoundingClientRect();
    return [...rows.values()].filter(row => {
      if (row.sender === role || row.readAt !== null) return false;
      const rect = row.bubble.getBoundingClientRect();
      return Math.min(rect.bottom, clip.bottom) - Math.max(rect.top, clip.top) >= Math.min(20, rect.height);
    }).slice(0, 200).map(row => row.id);
  }

  async function poll() {
    if (loading || !authorized || !visible()) return;
    clearTimeout(pollTimer);
    loading = true;
    const generation = activeView;
    try {
      const before = Date.now();
      const state = await api('/api/messages');
      if (generation !== activeView || !visible()) return;
      clockOffset = state.now - (before + Date.now()) / 2;
      role = state.role;
      form.hidden = false;
      status.textContent = role === 0 ? '在线 · 主入口' : '在线 · 来宾入口';
      await render(state.messages, generation);
      if (generation !== activeView || !visible()) return;
      const ids = visibleUnread();
      if (!ids.length) return;
      const { receipts } = await api('/api/read', { ids });
      if (generation !== activeView) return;
      for (const id of ids) {
        if (!rows.has(id)) continue;
        if (receipts[id]) setReceipt(rows.get(id), receipts[id]);
        else remove(id);
      }
      expire();
    } catch (failure) {
      if (generation !== activeView) return;
      clear();
      authorized = failure.status !== 401;
      status.textContent = authorized ? '连接中断 · 正在重试' : '入口无效';
      empty.textContent = authorized ? '正在重新连接…' : '请检查专用链接是否完整。';
      form.hidden = !authorized || role === undefined;
    } finally {
      loading = false;
      if (authorized && visible()) pollTimer = setTimeout(poll, generation === activeView ? 3000 : 0);
    }
  }

  function suspend() {
    activeView += 1;
    clearTimeout(pollTimer);
    clear();
  }

  window.addEventListener('focus', poll);
  window.addEventListener('blur', suspend);
  window.addEventListener('pageshow', poll);
  window.addEventListener('pagehide', suspend);
  window.addEventListener('hashchange', () => location.reload());
  document.addEventListener('visibilitychange', () => visible() ? poll() : suspend());
  window.addEventListener('online', poll);
  window.addEventListener('offline', () => {
    suspend();
    status.textContent = '离线';
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const content = draft.value.trim();
    if (!content || send.disabled) return;
    error.hidden = true;
    send.disabled = true;
    try {
      if (pending?.content !== content) {
        const id = Array.from(crypto.getRandomValues(new Uint8Array(16)),
          byte => byte.toString(16).padStart(2, '0')).join('');
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const encrypted = await crypto.subtle.encrypt(
          { name: 'AES-GCM', iv, additionalData: authenticatedData(id, role) },
          key, encoder.encode(content),
        );
        pending = { content, body: { id, iv: encode(iv), ciphertext: encode(new Uint8Array(encrypted)) } };
      }
      await api('/api/messages', pending.body);
      pending = undefined;
      if (draft.value.trim() === content) draft.value = '';
      await poll();
    } catch (failure) {
      error.textContent = failure.message + '，可以重试。';
      error.hidden = false;
    } finally {
      send.disabled = false;
    }
  });
  await poll();
}
