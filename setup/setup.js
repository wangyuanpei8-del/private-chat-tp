import { repoFromLocation, makeApi, toBase64Url, encodeName } from '../common.js?v=22';

const $ = selector => document.querySelector(selector);
const notice = $('#notice');
const button = $('#create');
const repo = repoFromLocation();

function say(text, tone = '') {
  notice.textContent = text;
  notice.dataset.tone = tone;
}

if (!repo) say('请通过 GitHub Pages 的地址打开这个页面（https://用户名.github.io/仓库名/setup/）。', 'error');

button.addEventListener('click', async () => {
  const token = $('#token').value.trim();
  if (!/^[A-Za-z0-9_]{20,}$/.test(token)) return say('令牌格式不对，请完整复制 github_pat_ 开头的那一串。', 'error');
  if (!repo) return;
  button.disabled = true;
  say('正在创建…');
  const api = makeApi(token);
  try {
    const { data: issue } = await api('POST', `/repos/${repo}/issues`, {
      title: 'notes',
      body: 'Encrypted data. Do not edit.',
    });
    // Locked: only people with write access (i.e. this token) can comment. Closed: keeps the issue list tidy.
    await api('PUT', `/repos/${repo}/issues/${issue.number}/lock`, { lock_reason: 'off-topic' }).catch(() => {});
    await api('PATCH', `/repos/${repo}/issues/${issue.number}`, { state: 'closed', state_reason: 'completed' }).catch(() => {});

    const key = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    const base = new URL('../', location.href);
    base.hash = '';
    base.search = location.search;
    const name = $('#name').value.trim();
    const suffix = name ? '.' + encodeName(name) : '';
    const link = role => `${base.href}#${role}.${issue.number}.${token}.${key}${suffix}`;
    $('#link-a').value = link('a');
    $('#link-b').value = link('b');
    $('#open').href = link('a');
    $('#result').hidden = false;
    say('完成！复制下面两条链接。', 'ok');
  } catch (error) {
    const why = error.status === 401 ? '令牌无效或已过期。'
      : error.status === 403 || error.status === 404 ? `令牌没有 ${repo} 的 Issues 读写权限，或仓库没有开启 Issues。`
      : '网络错误：' + error.message;
    say('失败：' + why, 'error');
  } finally {
    button.disabled = false;
  }
});

document.addEventListener('click', async event => {
  const id = event.target.dataset?.copy;
  if (!id) return;
  const input = $('#' + id);
  try {
    await navigator.clipboard.writeText(input.value);
    event.target.textContent = '已复制';
    setTimeout(() => { event.target.textContent = '复制'; }, 1500);
  } catch {
    input.select();
  }
});
