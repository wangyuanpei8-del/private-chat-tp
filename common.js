// Shared by the chat page and the setup page.

const API = 'https://api.github.com';
const PREFIX = 'pc1 ';
export const HOUR = 60 * 60 * 1000;
export const READ_TTL = 3 * HOUR;   // after the other person has seen it
export const UNREAD_TTL = 24 * HOUR; // after sending, if never seen

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

export const toBase64 = bytes => btoa(Array.from(bytes, b => String.fromCharCode(b)).join(''));
export const fromBase64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
export const toBase64Url = bytes => toBase64(bytes).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
export const fromBase64Url = text => fromBase64(text.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - text.length % 4) % 4));

// The site is served from https://<owner>.github.io/<repo>/, so the repo that
// stores the messages is the one hosting the page. ?repo=owner/name overrides it.
export function repoFromLocation(loc = location) {
  const override = new URLSearchParams(loc.search).get('repo');
  if (override && /^[\w.-]+\/[\w.-]+$/.test(override)) return override;
  const owner = loc.hostname.endsWith('.github.io') ? loc.hostname.split('.')[0] : '';
  const repo = loc.pathname.split('/').filter(Boolean)[0] || '';
  return owner && repo ? owner + '/' + repo : '';
}

// Link fragment: #<a|b>.<issue number>.<GitHub token>.<AES key>[.<room name>], key and name base64url.
// The room name lives only in the link, so it never appears in the public repo.
export const LINK_PATTERN = /^#([ab])\.(\d+)\.([A-Za-z0-9_]+)\.([A-Za-z0-9_-]{43})(?:\.([A-Za-z0-9_-]{1,200}))?$/;
export const DEFAULT_TITLE = 'Tide';

export const encodeName = name => toBase64Url(new TextEncoder().encode(name));
export function decodeName(encoded) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(fromBase64Url(encoded)).trim().slice(0, 40); } catch { return ''; }
}

export function makeApi(token) {
  // timeout: how long the request may go without progress. A big answer on a slow link keeps
  // going while bytes arrive; only a stalled one is given up (then retried by the caller).
  return async function api(method, path, body, headers = {}, timeout = 15000) {
    const controller = new AbortController();
    let timer = setTimeout(() => controller.abort(), timeout);
    const alive = () => { clearTimeout(timer); timer = setTimeout(() => controller.abort(), timeout); };
    try {
      const response = await fetch(API + path, {
        method,
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: 'Bearer ' + token,
          'X-GitHub-Api-Version': '2022-11-28',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...headers,
        },
        body: body ? JSON.stringify(body) : undefined,
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal: controller.signal,
      });
      if (response.status === 304 || response.status === 204) return { status: response.status, headers: response.headers, data: null };
      alive();
      let text = '';
      if (response.body) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        for (let part; !(part = await reader.read()).done;) { alive(); text += decoder.decode(part.value, { stream: true }); }
        text += decoder.decode();
      } else text = await response.text();
      let data = null;
      try { data = JSON.parse(text); } catch {}
      if (!response.ok) {
        const error = new Error(data?.message || 'HTTP ' + response.status);
        error.status = response.status;
        // Rate limited: how long GitHub asks us to wait (Retry-After, or until the quota resets), in ms.
        if (response.status === 403 || response.status === 429) {
          const after = Number(response.headers.get('retry-after'));
          const reset = Number(response.headers.get('x-ratelimit-reset'));
          if (after > 0) error.retryAfter = after * 1000;
          else if (response.headers.get('x-ratelimit-remaining') === '0' && reset > 0) error.retryAfter = Math.max(1000, reset * 1000 - Date.now());
          else if (/rate limit/i.test(error.message)) error.retryAfter = 60_000; // secondary limit without a hint: GitHub says wait a minute
        }
        throw error;
      }
      return { status: response.status, headers: response.headers, data };
    } finally {
      clearTimeout(timer);
    }
  };
}

export async function importKey(encoded) {
  return crypto.subtle.importKey('raw', fromBase64Url(encoded), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

const aad = label => encoder.encode(label);

// AES-GCM over raw bytes; output is base64(iv || ciphertext).
export async function encryptBytes(key, label, bytes) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(label) }, key, bytes));
  const out = new Uint8Array(iv.length + sealed.length);
  out.set(iv);
  out.set(sealed, iv.length);
  return toBase64(out);
}

export async function decryptBytes(key, label, cipher) {
  const bytes = fromBase64(cipher);
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: aad(label) }, key, bytes.slice(12)));
}

export const encryptJson = (key, label, value) => encryptBytes(key, label, encoder.encode(JSON.stringify(value)));
export const decryptJson = async (key, label, cipher) => JSON.parse(decoder.decode(await decryptBytes(key, label, cipher)));

// Message payload (meta.k === 'j'): [4-byte header length][header JSON][optional binary, e.g. an image].
export function packPayload(header, data = new Uint8Array(0)) {
  const json = encoder.encode(JSON.stringify(header));
  const out = new Uint8Array(4 + json.length + data.length);
  new DataView(out.buffer).setUint32(0, json.length);
  out.set(json, 4);
  out.set(data, 4 + json.length);
  return out;
}

export function unpackPayload(bytes) {
  const length = new DataView(bytes.buffer, bytes.byteOffset).getUint32(0);
  return { header: JSON.parse(decoder.decode(bytes.subarray(4, 4 + length))), data: bytes.subarray(4 + length) };
}

// GitHub caps a comment at 65536 characters; long ciphertexts are split across comments.
export const CHUNK_CHARS = 60000;

// Shared settings (nicknames) live encrypted in the issue body after this marker.
export const CONFIG_MARK = 'pc1cfg ';

// Comment body: "pc1 {json meta}\n<ciphertext>". The meta stays readable so the
// cleanup workflow can tell when a message expires without the key.
export function formatBody(meta, cipher) {
  return PREFIX + JSON.stringify(meta) + '\n' + cipher;
}

export function parseBody(body) {
  if (typeof body !== 'string' || !body.startsWith(PREFIX)) return null;
  const newline = body.indexOf('\n');
  if (newline < 0) return null;
  try {
    const meta = JSON.parse(body.slice(PREFIX.length, newline));
    if (meta.f !== 'a' && meta.f !== 'b') return null;
    return { meta, cipher: body.slice(newline + 1).trim() };
  } catch {
    return null;
  }
}

// When a comment disappears, in server time (ms). meta.r is the read time in ms.
export function expiresAt(comment, meta) {
  if (meta.r) return meta.r + READ_TTL;
  return Date.parse(comment.created_at) + UNREAD_TTL;
}

// ---------- device cache (IndexedDB key-value) ----------

let dbPromise;
function db() {
  dbPromise ||= new Promise((resolve, reject) => {
    const request = indexedDB.open('notes', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('kv');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}

function kv(mode, action) {
  return db().then(database => new Promise((resolve, reject) => {
    const request = action(database.transaction('kv', mode).objectStore('kv'));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }));
}

export const cacheGet = key => kv('readonly', store => store.get(key));
export const cacheSet = (key, value) => kv('readwrite', store => store.put(value, key));
export const cacheDelete = key => kv('readwrite', store => store.delete(key));
