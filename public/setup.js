const generate = document.querySelector('#generate');
const notice = document.querySelector('#notice');
const result = document.querySelector('#result');

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

async function digest(token) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

generate.addEventListener('click', async () => {
  generate.disabled = true;
  notice.textContent = '';
  try {
    const key = randomToken();
    const owner = randomToken();
    const guest = randomToken();
    const [ownerHash, guestHash] = await Promise.all([digest(owner), digest(guest)]);
    document.querySelector('#owner-link').value = location.origin + '/#' + owner + '.' + key;
    document.querySelector('#guest-link').value = location.origin + '/#' + guest + '.' + key;
    document.querySelector('#owner-hash').value = ownerHash;
    document.querySelector('#guest-hash').value = guestHash;
    result.hidden = false;
    document.querySelector('#owner-link').focus();
  } catch {
    notice.textContent = '无法生成入口。请用现代浏览器打开 HTTPS 地址后重试。';
    generate.disabled = false;
  }
});

for (const field of result.querySelectorAll('input')) {
  field.addEventListener('focus', () => field.select());
  field.addEventListener('click', () => field.select());
}
