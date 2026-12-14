// POST /api/orders/logout: clears the session cookie on this device.
import type { Config } from '@netlify/functions';
import { clearCookie } from '../lib/session';
import { json } from '../lib/http';

export default async (req: Request) => {
  const url = new URL(req.url);
  const origin = req.headers.get('origin');
  if (origin && origin !== url.origin) return json({ error: 'Blocked.' }, 403);
  return json({ ok: true }, 200, { 'Set-Cookie': clearCookie(url) });
};

export const config: Config = { path: '/api/orders/logout', method: 'POST' };
