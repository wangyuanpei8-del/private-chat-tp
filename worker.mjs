import { DurableObject } from 'cloudflare:workers';
import { timingSafeEqualHex, sha256Hex, TOKEN, HASH } from './auth.mjs';

const HOUR = 3600000;
const UNREAD_TTL = 24 * HOUR;
const READ_TTL = 3 * HOUR;
const MAX_MESSAGES = 500;
const MAX_BODY_BYTES = 24576;
const ID = /^[a-f0-9]{32}$/;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const ROOM_NAME = 'private-chat';
const PAGES = new Set(['/', '/chat.js', '/chat.css', '/setup', '/setup/', '/setup.js']);

const headers = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=31536000',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
};
const json = (data, status = 200) => Response.json(data, { status, headers });
const fail = (status, error, extra) => json({ error, ...extra }, status);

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
      if (bytes > MAX_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      body += decoder.decode(chunk.value, { stream: true });
    }
    body += decoder.decode();
    const result = JSON.parse(body);
    return result && typeof result === 'object' && !Array.isArray(result) ? result : null;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (!path.startsWith('/api/')) {
      if (request.method !== 'GET' && request.method !== 'HEAD') return fail(405, '请求方式无效');
      if (!PAGES.has(path)) return fail(404, '未找到页面');
      const asset = await env.ASSETS.fetch(request);
      const response = new Response(asset.body, asset);
      for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
      return response;
    }

    // The room only ever sees a SHA-256 of the link token, never the token itself.
    const token = request.headers.get('Authorization')?.match(/^Bearer (.+)$/)?.[1] || '';
    const forwarded = new Headers();
    if (TOKEN.test(token)) forwarded.set('X-Token-Hash', await sha256Hex(token));

    let body = null;
    if (request.method === 'POST') {
      body = await readBody(request);
      if (!body) return fail(400, '请求格式无效');
    } else if (request.method !== 'GET') {
      return fail(405, '请求方式无效');
    }
    return env.ROOM.getByName(ROOM_NAME).fetch('https://room' + path + url.search, {
      method: request.method,
      headers: forwarded,
      body: body && JSON.stringify(body),
    });
  },
};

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
    this.sql.exec(`CREATE TABLE IF NOT EXISTS pairing (
      only INTEGER PRIMARY KEY CHECK (only = 1), ownerHash TEXT NOT NULL, guestHash TEXT NOT NULL, createdAt INTEGER NOT NULL
    )`);
  }

  pairing() {
    return this.sql.exec('SELECT ownerHash, guestHash FROM pairing').toArray()[0] || null;
  }

  /** Returns 0 for the owner link, 1 for the guest link, or -1. */
  roleOf(tokenHash, pairing) {
    if (!pairing || !tokenHash) return -1;
    // Check both, so timing does not reveal which one matched.
    const owner = timingSafeEqualHex(tokenHash, pairing.ownerHash);
    const guest = timingSafeEqualHex(tokenHash, pairing.guestHash);
    return owner ? 0 : guest ? 1 : -1;
  }

  async cleanAndSchedule(now) {
    this.sql.exec('DELETE FROM messages WHERE expiresAt <= ?', now);
    const next = this.sql.exec('SELECT min(expiresAt) AS expiry FROM messages').one().expiry;
    if (next === null) await this.storage.deleteAlarm();
    else await this.storage.setAlarm(next);
  }

  async alarm() {
    await this.cleanAndSchedule(Date.now());
  }

  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    const now = Date.now();
    const pairing = this.pairing();
    const role = this.roleOf(request.headers.get('X-Token-Hash'), pairing);

    if (path === '/api/status' && request.method === 'GET') {
      return json({ ready: Boolean(pairing) });
    }

    if (path === '/api/setup' && request.method === 'POST') {
      return this.setup(await request.json(), pairing, role, now);
    }

    if (role < 0) {
      return fail(401, pairing ? '这条链接已失效' : '聊天室还没有设置', { reason: pairing ? 'link_invalid' : 'not_set_up' });
    }

    if (path === '/api/messages' && request.method === 'GET') {
      // Every poll returns the state of every live message, but ciphertext only
      // for messages sent at or after `since` (the newest one the client has).
      const since = Number(url.searchParams.get('since')) || 0;
      const messages = this.sql.exec(
        `SELECT id, sender, sentAt, readAt, expiresAt,
                CASE WHEN sentAt >= ? THEN iv END AS iv,
                CASE WHEN sentAt >= ? THEN ciphertext END AS ciphertext
         FROM messages WHERE expiresAt > ? ORDER BY sentAt, rowid`,
        since, since, now,
      ).toArray();
      return json({ now, role, messages });
    }

    if (request.method !== 'POST') return fail(405, '请求方式无效');
    const body = await request.json();
    if (path === '/api/messages') return this.send(body, role, now);
    if (path === '/api/read') return this.markRead(body, role, now);
    if (path === '/api/delete') return this.takeBack(body, role, now);
    return fail(404, '未找到接口');
  }

  async setup(body, pairing, role, now) {
    const { ownerHash, guestHash } = body;
    if (typeof ownerHash !== 'string' || typeof guestHash !== 'string' ||
        !HASH.test(ownerHash) || !HASH.test(guestHash) || ownerHash === guestHash) {
      return fail(400, '入口格式无效');
    }
    // The first visitor to /setup/ claims the room. After that, only the owner
    // link can replace the pair, and doing so wipes every stored message.
    if (pairing && role !== 0) return fail(409, '聊天室已经设置过了', { reason: 'already_set_up' });
    this.storage.transactionSync(() => {
      this.sql.exec('DELETE FROM messages');
      this.sql.exec('INSERT OR REPLACE INTO pairing VALUES (1, ?, ?, ?)', ownerHash, guestHash, now);
    });
    await this.storage.deleteAlarm();
    return json({ ok: true }, 201);
  }

  async send(body, role, now) {
    if (typeof body.id !== 'string' || !ID.test(body.id) ||
        typeof body.iv !== 'string' || body.iv.length !== 16 || !B64.test(body.iv) ||
        typeof body.ciphertext !== 'string' || body.ciphertext.length < 24 ||
        body.ciphertext.length > 22000 || body.ciphertext.length % 4 || !B64.test(body.ciphertext)) {
      return fail(400, '消息格式无效');
    }
    this.sql.exec('DELETE FROM messages WHERE expiresAt <= ?', now);
    const existing = this.sql.exec('SELECT sender, iv, ciphertext, sentAt, readAt, expiresAt FROM messages WHERE id = ?', body.id).toArray()[0];
    if (existing) {
      // A retry of a send whose response was lost: answer as if it just worked.
      if (existing.sender === role && existing.iv === body.iv && existing.ciphertext === body.ciphertext) {
        const { sentAt, readAt, expiresAt } = existing;
        return json({ now, message: { id: body.id, sender: role, sentAt, readAt, expiresAt } });
      }
      return fail(409, '消息编号重复');
    }
    if (this.sql.exec('SELECT count(*) AS count FROM messages').one().count >= MAX_MESSAGES) {
      return fail(429, '暂存的消息太多了，请等旧消息到期后再发');
    }
    this.sql.exec('INSERT INTO messages VALUES (?, ?, ?, ?, ?, NULL, ?)',
      body.id, role, body.iv, body.ciphertext, now, now + UNREAD_TTL);
    await this.cleanAndSchedule(now);
    return json({ now, message: { id: body.id, sender: role, sentAt: now, readAt: null, expiresAt: now + UNREAD_TTL } }, 201);
  }

  async markRead(body, role, now) {
    if (!Array.isArray(body.ids) || body.ids.length > 200 ||
        !body.ids.every(id => typeof id === 'string' && ID.test(id))) return fail(400, '回执无效');
    const receipts = {};
    this.storage.transactionSync(() => {
      for (const id of new Set(body.ids)) {
        this.sql.exec('UPDATE messages SET readAt = ?, expiresAt = ? WHERE id = ? AND sender != ? AND readAt IS NULL AND expiresAt > ?',
          now, now + READ_TTL, id, role, now);
        const found = this.sql.exec('SELECT readAt, expiresAt FROM messages WHERE id = ? AND sender != ? AND expiresAt > ?',
          id, role, now).toArray()[0];
        if (found) receipts[id] = found;
      }
    });
    await this.cleanAndSchedule(now);
    return json({ now, receipts });
  }

  async takeBack(body, role, now) {
    if (typeof body.id !== 'string' || !ID.test(body.id)) return fail(400, '消息编号无效');
    // Only the sender can take a message back. Taking back one that is already gone is fine.
    this.sql.exec('DELETE FROM messages WHERE id = ? AND sender = ?', body.id, role);
    await this.cleanAndSchedule(now);
    return json({ now });
  }
}
