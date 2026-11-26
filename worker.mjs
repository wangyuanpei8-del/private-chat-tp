const HOUR = 3600000;
const ID = /^[a-f0-9]{32}$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const HASH = /^[a-f0-9]{64}$/;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const headers = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
};
const json = (data, status = 200) => Response.json(data, { status, headers });
const fail = (status, error) => json({ error }, status);

async function readBody(request) {
  if (!request.headers.get('content-type')?.startsWith('application/json') || !request.body) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let body = '';
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.length;
      if (bytes > 24576) {
        await reader.cancel();
        return null;
      }
      body += decoder.decode(chunk.value, { stream: true });
    }
    body += decoder.decode();
    const result = JSON.parse(body);
    return result && typeof result === 'object' ? result : null;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

async function identify(request, env) {
  const token = request.headers.get('Authorization')?.match(/^Bearer (.+)$/)?.[1] || '';
  if (!TOKEN.test(token)) return -1;
  const values = [env.OWNER_HASH, env.GUEST_HASH];
  if (values.some(value => !HASH.test(value || '')) || values[0] === values[1]) return -1;
  const actual = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  const matches = values.map(expected => {
    const bytes = Uint8Array.from(expected.match(/../g), part => Number.parseInt(part, 16));
    return crypto.subtle.timingSafeEqual(actual, bytes);
  });
  return matches.indexOf(true);
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (!['/api/messages', '/api/read'].includes(path)) {
      if (request.method !== 'GET' || !['/', '/chat.js', '/chat.css', '/setup', '/setup/', '/setup.js'].includes(path)) return fail(404, '未找到页面');
      const asset = await env.ASSETS.fetch(request);
      const response = new Response(asset.body, asset);
      for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
      if (path === '/setup/' || path === '/setup') {
        response.headers.set('Content-Security-Policy', headers['Content-Security-Policy'].replace("connect-src 'self'", "connect-src 'none'"));
      }
      return response;
    }
    const role = await identify(request, env);
    if (role < 0) return fail(401, '入口无效');
    if (request.method === 'GET' && path === '/api/messages') {
      return env.ROOM.getByName('private-chat').fetch('https://internal/messages/' + role);
    }
    if (request.method !== 'POST') return fail(405, '请求方式无效');
    const body = await readBody(request);
    if (!body) return fail(400, '请求格式无效');
    return env.ROOM.getByName('private-chat').fetch(
      'https://internal/' + (path === '/api/read' ? 'read/' : 'messages/') + role,
      { method: 'POST', body: JSON.stringify(body) },
    );
  },
};

import { DurableObject } from "cloudflare:workers";

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.storage = ctx.storage;
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY, sender INTEGER NOT NULL, iv TEXT NOT NULL, ciphertext TEXT NOT NULL,
      sentAt INTEGER NOT NULL, readAt INTEGER, expiresAt INTEGER NOT NULL
    )`);
    this.sql.exec('CREATE INDEX IF NOT EXISTS expiry ON messages (expiresAt)');
  }

  async cleanAndSchedule(now) {
    this.sql.exec('DELETE FROM messages WHERE expiresAt <= ?', now);
    const next = this.sql.exec('SELECT min(expiresAt) AS expiry FROM messages').one().expiry;
    if (next !== null) await this.storage.setAlarm(next);
  }

  async alarm() {
    await this.cleanAndSchedule(Date.now());
  }

  async fetch(request) {
    const [, action, rawRole] = new URL(request.url).pathname.split('/');
    const role = Number(rawRole);
    if (request.method === 'GET') {
      const now = Date.now();
      const messages = this.sql.exec('SELECT * FROM messages WHERE expiresAt > ? ORDER BY sentAt, rowid', now).toArray();
      return json({ now, role, messages });
    }
    const body = await request.json();
    const now = Date.now();
    if (action === 'read') {
      if (!Array.isArray(body.ids) || body.ids.length > 200 ||
          !body.ids.every(id => typeof id === 'string' && ID.test(id))) return fail(400, '回执无效');
      const receipts = {};
      this.storage.transactionSync(() => {
        for (const id of new Set(body.ids)) {
          this.sql.exec('UPDATE messages SET readAt = ?, expiresAt = ? WHERE id = ? AND sender != ? AND readAt IS NULL AND expiresAt > ?',
            now, now + 3 * HOUR, id, role, now);
          const found = this.sql.exec('SELECT readAt, expiresAt FROM messages WHERE id = ? AND sender != ? AND expiresAt > ?',
            id, role, now).toArray()[0];
          if (found) receipts[id] = found;
        }
      });
      await this.cleanAndSchedule(now);
      return json({ now, receipts });
    }
    if (typeof body.id !== 'string' || !ID.test(body.id) ||
        typeof body.iv !== 'string' || body.iv.length !== 16 || !B64.test(body.iv) ||
        typeof body.ciphertext !== 'string' || body.ciphertext.length < 24 ||
        body.ciphertext.length > 22000 || body.ciphertext.length % 4 || !B64.test(body.ciphertext)) {
      return fail(400, '消息格式无效');
    }
    this.sql.exec('DELETE FROM messages WHERE expiresAt <= ?', now);
    const existing = this.sql.exec('SELECT sender, iv, ciphertext FROM messages WHERE id = ?', body.id).toArray()[0];
    if (existing) {
      if (existing.sender === role && existing.iv === body.iv && existing.ciphertext === body.ciphertext) {
        await this.cleanAndSchedule(now);
        return json({ now });
      }
      return fail(409, '消息编号重复');
    }
    if (this.sql.exec('SELECT count(*) AS count FROM messages').one().count >= 500) return fail(429, '暂存区已满');
    this.sql.exec('INSERT INTO messages VALUES (?, ?, ?, ?, ?, NULL, ?)',
      body.id, role, body.iv, body.ciphertext, now, now + 24 * HOUR);
    await this.cleanAndSchedule(now);
    return json({ now }, 201);
  }
}
