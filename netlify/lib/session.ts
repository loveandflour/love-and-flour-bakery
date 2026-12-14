// Orders page session: an HMAC-signed cookie. Web Crypto only, so the same code runs
// in the edge guard (Deno) and the API functions (Node).
//
// token = base64url(JSON {exp, v}) + "." + base64url(HMAC-SHA256(secret, payload))
// `v` is a fingerprint of the password hash: changing the password logs every
// device out.

declare const Netlify: { env: { get(name: string): string | undefined } } | undefined;

export const SESSION_DAYS = 30;
const enc = new TextEncoder();
const dec = new TextDecoder();

function rawEnv(name: string): string | undefined {
  try {
    const v = typeof Netlify !== 'undefined' ? Netlify?.env.get(name) : undefined;
    if (v !== undefined) return v;
  } catch {
    // not on Netlify
  }
  // @ts-ignore process exists in Node functions, not in Deno
  return typeof process !== 'undefined' ? process.env[name] : undefined;
}

/**
 * A setting from Netlify's environment variables. Forgiving about how it was
 * pasted: surrounding spaces, quotes or <angle brackets> (from a placeholder
 * like "<the token>"), or a whole "NAME=value" line as the value.
 */
const WRAPPERS: [string, string][] = [
  ['"', '"'],
  ["'", "'"],
  ['<', '>'],
];

function tidy(name: string, value: string): string {
  const v = value.trim();
  for (const [open, close] of WRAPPERS) {
    if (v.length > 1 && v.startsWith(open) && v.endsWith(close)) return tidy(name, v.slice(1, -1));
  }
  if (v.startsWith(`${name}=`)) return tidy(name, v.slice(name.length + 1));
  return v;
}

export function getEnv(name: string): string | undefined {
  const v = rawEnv(name);
  return v === undefined ? undefined : tidy(name, v);
}

/** Why the orders page isn't set up, without revealing any secret (for the logs). */
export function setupProblem() {
  const secret = getEnv('ORDERS_SESSION_SECRET');
  const hash = getEnv('ORDERS_PASSWORD_HASH');
  if (!secret) return 'ORDERS_SESSION_SECRET is missing';
  if (secret.length < 32) return `ORDERS_SESSION_SECRET is too short (${secret.length} characters, needs 32+)`;
  if (!hash) return 'ORDERS_PASSWORD_HASH is missing';
  if (!hash.startsWith('scrypt:')) return `ORDERS_PASSWORD_HASH doesn't look like the password tool's output (starts "${hash.slice(0, 7)}", ${hash.length} characters)`;
  if (hash.split(':').length !== 6) return `ORDERS_PASSWORD_HASH looks cut off (${hash.split(':').length} parts, expected 6)`;
  return null;
}

function toB64url(bytes: Uint8Array) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(s: string) {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

async function hmacKey(secret: string) {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

async function fingerprint(passwordHash: string) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(passwordHash)));
  return toB64url(d).slice(0, 16);
}

export async function createToken(secret: string, passwordHash: string, now = Date.now()) {
  const payload = toB64url(
    enc.encode(JSON.stringify({ exp: now + SESSION_DAYS * 86400_000, v: await fingerprint(passwordHash) })),
  );
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(payload)));
  return `${payload}.${toB64url(sig)}`;
}

export async function verifyToken(token: string, secret: string, passwordHash: string, now = Date.now()) {
  try {
    const [payload, sig, extra] = token.split('.');
    if (!payload || !sig || extra !== undefined || token.length > 512) return false;
    // crypto.subtle.verify compares in constant time
    const ok = await crypto.subtle.verify('HMAC', await hmacKey(secret), fromB64url(sig), enc.encode(payload));
    if (!ok) return false;
    const data = JSON.parse(dec.decode(fromB64url(payload)));
    if (typeof data?.exp !== 'number' || data.exp < now) return false;
    return data.v === (await fingerprint(passwordHash));
  } catch {
    return false;
  }
}

/** The secrets, or null if the orders page isn't set up (then nobody can log in). */
export function secrets() {
  if (setupProblem()) return null;
  return { secret: getEnv('ORDERS_SESSION_SECRET')!, hash: getEnv('ORDERS_PASSWORD_HASH')! };
}

// __Host- cookies need https; local dev runs on http://localhost.
export const cookieName = (url: URL) => (url.protocol === 'https:' ? '__Host-orders' : 'orders');

export function readCookie(req: Request, name: string) {
  const header = req.headers.get('cookie') ?? '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

export function sessionCookie(url: URL, token: string) {
  const secure = url.protocol === 'https:' ? '; Secure' : '';
  return `${cookieName(url)}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}${secure}`;
}

export function clearCookie(url: URL) {
  const secure = url.protocol === 'https:' ? '; Secure' : '';
  return `${cookieName(url)}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure}`;
}

export async function isAuthed(req: Request) {
  const s = secrets();
  if (!s) return false;
  const token = readCookie(req, cookieName(new URL(req.url)));
  return token ? verifyToken(token, s.secret, s.hash) : false;
}
