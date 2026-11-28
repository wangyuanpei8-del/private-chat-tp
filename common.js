// Shared by the chat page and the setup page.

export const API = 'https://api.github.com';
export const PREFIX = 'pc1 ';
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
export const DEFAULT_TITLE = 'Notes';

export const encodeName = name => toBase64Url(new TextEncoder().encode(name));
export function decodeName(encoded) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(fromBase64Url(encoded)).trim().slice(0, 40); } catch { return ''; }
}

export function makeApi(token) {
  return async function api(method, path, body, headers = {}) {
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
      signal: AbortSignal.timeout(15000),
    });
    if (response.status === 304 || response.status === 204) return { status: response.status, headers: response.headers, data: null };
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const error = new Error(data?.message || 'HTTP ' + response.status);
      error.status = response.status;
      throw error;
    }
    return { status: response.status, headers: response.headers, data };
  };
}

export async function importKey(encoded) {
  return crypto.subtle.importKey('raw', fromBase64Url(encoded), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

const aad = from => encoder.encode('pc1|' + from);

export async function encrypt(key, from, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(from) }, key, encoder.encode(text)));
  const out = new Uint8Array(iv.length + sealed.length);
  out.set(iv);
  out.set(sealed, iv.length);
  return toBase64(out);
}

export async function decrypt(key, from, cipher) {
  const bytes = fromBase64(cipher);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: aad(from) }, key, bytes.slice(12));
  return decoder.decode(plain);
}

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

// When a comment disappears, in server time (ms).
export function expiresAt(comment, meta) {
  return meta.r ? Date.parse(comment.updated_at) + READ_TTL : Date.parse(comment.created_at) + UNREAD_TTL;
}
