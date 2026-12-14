// Small helpers shared by the orders API functions.
import { isAuthed } from './session';

export const PRIVATE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
};

export function json(data: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...PRIVATE_HEADERS, ...headers },
  });
}

export const fail = (status: number, error: string) => json({ error }, status);

/**
 * Every orders API call needs a valid session. Calls that change something
 * must also come from this site's own pages: same Origin, plus a custom header
 * a cross-site form can't send (CSRF).
 */
export async function guard(req: Request, opts: { write?: boolean } = {}) {
  if (!(await isAuthed(req))) return fail(401, 'Please log in again.');
  if (opts.write) {
    const origin = req.headers.get('origin');
    if (origin !== new URL(req.url).origin || req.headers.get('x-orders') !== '1') return fail(403, 'Blocked.');
  }
  return null;
}

export async function readJson<T = unknown>(req: Request, maxBytes = 200_000): Promise<T | null> {
  const text = await req.text();
  if (text.length > maxBytes) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}
