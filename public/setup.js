const $ = selector => document.querySelector(selector);
const notice = $('#notice');

function say(text, tone = '') {
  notice.textContent = text;
  notice.dataset.tone = tone;
}

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

async function sha256Hex(text) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

async function call(path, body, token) {
  const response = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body && JSON.stringify(body),
    credentials: 'omit',
    cache: 'no-store',
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error || '连接失败'), { status: response.status });
  return data;
}

async function pair(currentOwnerToken) {
  const key = randomToken();
  const owner = randomToken();
  const guest = randomToken();
  await call('/api/setup', { ownerHash: await sha256Hex(owner), guestHash: await sha256Hex(guest) }, currentOwnerToken);
  const ownerLink = location.origin + '/#' + owner + '.' + key;
  $('#owner-link').value = ownerLink;
  $('#guest-link').value = location.origin + '/#' + guest + '.' + key;
  $('#open').href = ownerLink;
  $('#fresh').hidden = true;
  $('#taken').hidden = true;
  $('#result').hidden = false;
  say('已启用。复制两条链接后就可以开始聊天了。', 'ok');
  window.addEventListener('beforeunload', event => event.preventDefault(), { once: true });
}

async function guarded(button, action) {
  button.disabled = true;
  say('');
  try {
    await action();
  } catch (failure) {
    say(failure.message + '。', 'error');
    button.disabled = false;
  }
}

$('#create').addEventListener('click', event => guarded(event.currentTarget, async () => {
  try {
    await pair();
  } catch (failure) {
    if (failure.status === 409) { show(true); throw new Error('刚刚已经有人完成了设置'); }
    throw failure;
  }
}));

$('#replace').addEventListener('click', event => guarded(event.currentTarget, async () => {
  const token = /#([A-Za-z0-9_-]{43})\./.exec($('#current').value.trim())?.[1];
  if (!token) throw new Error('请粘贴完整的主入口链接');
  try {
    await pair(token);
  } catch (failure) {
    if (failure.status === 409) throw new Error('这不是当前的主入口链接（来宾链接不能更换）');
    throw failure;
  }
}));

for (const button of document.querySelectorAll('[data-copy]')) {
  button.addEventListener('click', async () => {
    const field = document.getElementById(button.dataset.copy);
    field.select();
    try { await navigator.clipboard.writeText(field.value); } catch { document.execCommand('copy'); }
    button.textContent = '已复制';
    setTimeout(() => { button.textContent = '复制'; }, 1500);
  });
}
for (const field of document.querySelectorAll('input[readonly]')) field.addEventListener('focus', () => field.select());

function show(taken) {
  $('#fresh').hidden = taken;
  $('#taken').hidden = !taken;
}

if (!window.isSecureContext || !crypto.subtle) {
  say('请用较新的浏览器打开 https:// 地址。', 'error');
} else {
  call('/api/status').then(({ ready }) => show(ready), () => say('暂时连不上服务器，请稍后刷新。', 'error'));
}
