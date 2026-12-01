// Sends one push to the other person's phones for a new chat message.
// Skips it when that person is looking at the chat, or when the same sender
// already wrote in the last 90 seconds (a burst rings once).
import { readFileSync } from 'node:fs';
import crypto from 'node:crypto';
import webpush from 'web-push';

const TEXT = '降价啦，点击查看宝贝详情>>';
const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
const keys = JSON.parse(process.env.PUSH_KEYS || 'null');
if (!keys) { console.log('PUSH_KEYS secret not set'); process.exit(0); }

const meta = body => { try { return JSON.parse(body.slice(body.indexOf(' ') + 1, body.indexOf('\n'))); } catch { return null; } };
const comment = event.comment;
const me = meta(comment.body);
if (!me || (me.f !== 'a' && me.f !== 'b')) process.exit(0);
const them = me.f === 'a' ? 'b' : 'a';

// Recent comments: earlier messages from the same sender, and the other person's presence.
const created = Date.parse(comment.created_at);
const since = new Date(created - 120_000).toISOString();
const res = await fetch(`${event.issue.url}/comments?per_page=100&since=${since}`, {
  headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json' },
});
const recent = res.ok ? await res.json() : [];
const burst = recent.some(c => c.id !== comment.id && c.body.startsWith('pc1 ') && Date.parse(c.created_at) < created
  && created - Date.parse(c.created_at) < 90_000 && meta(c.body)?.f === me.f && !(meta(c.body)?.i > 0));
if (burst) { console.log('same sender wrote moments ago: skip'); process.exit(0); }
const looking = recent.some(c => c.body.startsWith('pc1p ') && meta(c.body)?.f === them && meta(c.body)?.o === 1
  && Date.now() - Date.parse(c.updated_at) < 65_000);
if (looking) { console.log('recipient is looking at the chat: skip'); process.exit(0); }

// The recipient's phones, sealed in the browser for this workflow only.
const line = (event.issue.body || '').split('\n').find(l => l.startsWith('pc1push '));
let phones = {};
try { phones = JSON.parse(line.slice(8))[them] || {}; } catch {}
const open = sealed => {
  const raw = Buffer.from(sealed, 'base64url');
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.setPrivateKey(Buffer.from(keys.seal.d, 'base64url'));
  const shared = ecdh.computeSecret(raw.subarray(0, 65));
  const aes = Buffer.from(crypto.hkdfSync('sha256', shared, Buffer.alloc(0), Buffer.from('pc1push'), 32));
  const iv = raw.subarray(65, 77), data = raw.subarray(77);
  const decipher = crypto.createDecipheriv('aes-256-gcm', aes, iv);
  decipher.setAuthTag(data.subarray(-16));
  return JSON.parse(Buffer.concat([decipher.update(data.subarray(0, -16)), decipher.final()]).toString());
};

webpush.setVapidDetails('https://wangyuanpei8-del.github.io/static-tp/', keys.vapidPublic, keys.vapidPrivate);
let sent = 0;
for (const sealed of Object.values(phones)) {
  try {
    await webpush.sendNotification(open(sealed), JSON.stringify({ t: TEXT }), { TTL: 6 * 3600, urgency: 'high' });
    sent++;
  } catch (error) {
    console.log('push failed:', error.statusCode || error.message);
  }
}
console.log(`pushed to ${sent} of ${Object.keys(phones).length} phone(s)`);
