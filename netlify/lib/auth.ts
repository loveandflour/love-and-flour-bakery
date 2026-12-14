// Password check and login rate limit (Node only: used by the login function).
//
// ORDERS_PASSWORD_HASH = "scrypt:<logN>:<r>:<p>:<salt b64>:<hash b64>"
// made by tools/orders-password.mjs.
import { scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { getStore } from '@netlify/blobs';

function scryptAsync(password: string, salt: Buffer, keylen: number, N: number, r: number, p: number) {
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(password, salt, keylen, { N, r, p, maxmem: 256 * N * r }, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

export async function verifyPassword(password: string, stored: string) {
  const parts = stored.split(':');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, logN, r, p, saltB64, hashB64] = parts;
  const expected = Buffer.from(hashB64, 'base64');
  if (password.length === 0 || password.length > 256 || expected.length < 16) return false;
  const actual = await scryptAsync(password, Buffer.from(saltB64, 'base64'), expected.length, 2 ** Number(logN), Number(r), Number(p));
  return timingSafeEqual(actual, expected);
}

// ---------- rate limit ----------
// Failed logins are counted per IP (hashed) and in total. 5 misses from one IP
// in 15 minutes locks that IP out for 15 minutes; 100 misses across everyone in
// an hour pauses all logins for the rest of that hour.
const WINDOW_IP = 15 * 60_000;
const MAX_IP = 5;
const WINDOW_ALL = 60 * 60_000;
const MAX_ALL = 100;

interface Count {
  fails: number;
  since: number;
}

const store = () => getStore({ name: 'orders-auth', consistency: 'strong' });

const ipKey = (ip: string, salt: string) => 'ip-' + createHash('sha256').update(`${salt}:${ip}`).digest('hex').slice(0, 32);

async function read(key: string, windowMs: number): Promise<Count> {
  const c = (await store().get(key, { type: 'json' })) as Count | null;
  if (!c || Date.now() - c.since > windowMs) return { fails: 0, since: Date.now() };
  return c;
}

export async function isLockedOut(ip: string, salt: string) {
  const [one, all] = await Promise.all([read(ipKey(ip, salt), WINDOW_IP), read('all', WINDOW_ALL)]);
  return one.fails >= MAX_IP || all.fails >= MAX_ALL;
}

export async function recordFailure(ip: string, salt: string) {
  const key = ipKey(ip, salt);
  const [one, all] = await Promise.all([read(key, WINDOW_IP), read('all', WINDOW_ALL)]);
  await Promise.all([
    store().setJSON(key, { fails: one.fails + 1, since: one.since }),
    store().setJSON('all', { fails: all.fails + 1, since: all.since }),
  ]);
}

export async function clearFailures(ip: string, salt: string) {
  await store().delete(ipKey(ip, salt));
}
