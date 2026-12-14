// Keeps /orders private: without a valid session every orders page redirects
// to the login page, and a logged-in visitor skips the login page. The API
// functions check the session again on their own.
import type { Config, Context } from '@netlify/edge-functions';
import { isAuthed } from '../lib/session.ts';

const PRIVATE = {
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "frame-ancestors 'none'",
  'Referrer-Policy': 'same-origin',
};

export default async (req: Request, context: Context) => {
  const url = new URL(req.url);
  const isLogin = url.pathname === '/orders/login' || url.pathname.startsWith('/orders/login/');
  const authed = await isAuthed(req);

  if (!authed && !isLogin) return redirect(url, '/orders/login/');
  if (authed && isLogin) return redirect(url, '/orders/');

  const res = await context.next();
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(PRIVATE)) out.headers.set(k, v);
  return out;
};

function redirect(url: URL, to: string) {
  return new Response(null, { status: 302, headers: { ...PRIVATE, Location: new URL(to, url).toString() } });
}

export const config: Config = { path: ['/orders', '/orders/*'] };
