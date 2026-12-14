// POST /api/orders/login  {password}  (JSON, or a plain form post without JS)
import type { Config, Context } from '@netlify/functions';
import { createToken, secrets, sessionCookie, setupProblem } from '../lib/session';
import { clearFailures, isLockedOut, recordFailure, verifyPassword } from '../lib/auth';
import { json, PRIVATE_HEADERS } from '../lib/http';

const MIN_MS = 450; // every answer takes about as long, right or wrong

export default async (req: Request, context: Context) => {
  const started = Date.now();
  const url = new URL(req.url);
  const isForm = (req.headers.get('content-type') ?? '').includes('application/x-www-form-urlencoded');

  // The even timing only matters once a password was actually checked. Other
  // answers go straight back: the wait is billed function time.
  const answer = async (ok: boolean, status: number, error?: string, cookie?: string, checked = false) => {
    const wait = MIN_MS - (Date.now() - started);
    if (checked && wait > 0) await new Promise((r) => setTimeout(r, wait));
    const headers: Record<string, string> = cookie ? { 'Set-Cookie': cookie } : {};
    if (isForm) {
      const to = ok ? '/orders/' : `/orders/login/?e=${status === 429 ? 'locked' : 'wrong'}`;
      return new Response(null, { status: 303, headers: { ...PRIVATE_HEADERS, ...headers, Location: to } });
    }
    return json(ok ? { ok: true } : { error }, status, headers);
  };

  const s = secrets();
  if (!s) {
    console.error('[orders-login] not set up:', setupProblem());
    return answer(false, 503, 'The orders page isn\'t set up yet.');
  }

  // only from this site's own login page
  const origin = req.headers.get('origin');
  if (origin && origin !== url.origin) return answer(false, 403, 'Blocked.');

  let password = '';
  try {
    if (isForm) password = new URLSearchParams(await req.text()).get('password') ?? '';
    else password = String(((await req.json()) as { password?: unknown })?.password ?? '');
  } catch {
    return answer(false, 400, 'Something went wrong. Try again.');
  }

  const ip = context.ip || 'unknown';
  if (await isLockedOut(ip, s.secret)) {
    return answer(false, 429, 'Too many tries. Wait 15 minutes and try again.');
  }

  if (!(await verifyPassword(password, s.hash))) {
    await recordFailure(ip, s.secret);
    return answer(false, 401, 'That password isn\'t right.', undefined, true);
  }

  await clearFailures(ip, s.secret);
  return answer(true, 200, undefined, sessionCookie(url, await createToken(s.secret, s.hash)), true);
};

export const config: Config = {
  path: '/api/orders/login',
  method: 'POST',
  // More than 10 tries a minute from one address get a 429 from Netlify's edge,
  // without running (and paying for) this function. Code-based rules work on
  // every plan; the free plan allows 2 per project and this is the only one.
  rateLimit: { windowLimit: 10, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};
