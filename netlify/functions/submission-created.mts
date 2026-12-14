/*
 * Runs after Netlify Forms accepts a submission (never for spam). Netlify signs
 * these events, so it can't be called from outside. For every cake order and
 * contact message it:
 *
 *   1. saves a copy for Vanessa's private page, /orders (Netlify Blobs),
 *   2. copies the customer's inspiration photos there too,
 *   3. rings her phone through Pushover.
 *
 * Each step is on its own: if one fails, the others still happen. All of it
 * runs alongside Netlify's email notification, so an order reaches her three
 * ways. (Dec 2026: the shop address got unsubscribed from those emails and 32
 * orders went unseen. This is why there are three.)
 *
 * Pushover keys live only in Netlify, never in this public repo:
 *   PUSHOVER_APP_TOKEN  (starts with "a", from the Application on pushover.net)
 *   PUSHOVER_USER_KEY   (starts with "u", shown in the Pushover app)
 * Without them the alert is skipped.
 */
import { fromSubmission, getPhoto, saveNew, type Order } from '../lib/orders';
import { getEnv } from '../lib/session';

export default async (req: Request) => {
  let payload: Record<string, unknown> | undefined;
  try {
    payload = ((await req.json()) as { payload?: Record<string, unknown> }).payload;
  } catch {
    return new Response('bad payload', { status: 400 });
  }
  const order = payload && fromSubmission(payload);
  if (!order) return new Response('ignored');

  const [saved, alerted] = await Promise.allSettled([save(order), alert(order)]);
  if (saved.status === 'rejected') console.error('[orders] save failed', saved.reason);
  if (alerted.status === 'rejected') console.error('[pushover] failed', alerted.reason);
  return new Response('ok');
};

async function save(order: Order) {
  await saveNew(order);
  // Copy the photos now, while Netlify's links are fresh.
  await Promise.allSettled(order.photos.map((_, n) => getPhoto(order, n)));
}

// ---------------------------------------------------------------- Pushover
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

function message(order: Order) {
  const f = order.fields;
  if (order.kind === 'cake') {
    const name = f.Name || 'Someone';
    // The page script writes a plain-English summary; its first line is a header.
    const summary = (f['Order summary'] || '').split('\n').slice(1).join('\n').trim();
    const fallback = [f.Flavor && `Flavor: ${f.Flavor}`, f['Date needed'] && `Needed: ${f['Date needed']} ${f['Pickup time'] || ''}`.trim(), f.Phone && `Phone: ${f.Phone}`]
      .filter(Boolean).join('\n');
    return { title: `New cake order: ${name}`, body: summary || fallback || 'Open the orders page to see it.', phone: f.Phone, name, priority: 1 };
  }
  const name = f.name || 'Someone';
  const body = [f.message, f.phone && `Phone: ${f.phone}`, f.email && `Email: ${f.email}`].filter(Boolean).join('\n\n');
  return { title: `New message from ${name}`, body: body || 'Open the orders page to see it.', phone: f.phone, name, priority: 0 };
}

async function alert(order: Order) {
  const token = getEnv('PUSHOVER_APP_TOKEN');
  const user = getEnv('PUSHOVER_USER_KEY');
  if (!token || !user) return;
  const m = message(order);
  const body = new URLSearchParams({
    token, user,
    title: clip(m.title, 250),
    message: clip(m.body, 1024),
    priority: String(m.priority), // 1 = rings even in the phone's quiet hours
  });
  const tel = String(m.phone || '').replace(/[^\d+]/g, '');
  if (tel) { body.set('url', `tel:${tel}`); body.set('url_title', clip(`Call ${m.name}`, 100)); }
  const res = await fetch('https://api.pushover.net/1/messages.json', { method: 'POST', body });
  if (!res.ok) console.error('[pushover]', res.status, await res.text());
}
