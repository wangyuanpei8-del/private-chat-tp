import { createHash, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const origin = new URL(process.argv[2] || 'http://localhost:8787/');
if ((origin.protocol !== 'https:' && !(origin.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(origin.hostname))) ||
    origin.pathname !== '/' || origin.search || origin.hash || origin.username || origin.password) {
  throw new Error('请提供 HTTPS 网站根地址，或本地开发地址。');
}
const key = randomBytes(32).toString('base64url');
const tokens = [randomBytes(32), randomBytes(32)].map(bytes => bytes.toString('base64url'));
const hash = value => createHash('sha256').update(value).digest('hex');
const [owner, guest] = tokens.map(token => new URL('/#' + token + '.' + key, origin).href);
const values = { OWNER_HASH: hash(tokens[0]), GUEST_HASH: hash(tokens[1]) };
writeFileSync('.room-secrets.json', JSON.stringify(values, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
console.log('主入口   ' + owner);
console.log('来宾入口 ' + guest);
console.log('已生成 .room-secrets.json。部署时只需要上传其中的哈希值。');
