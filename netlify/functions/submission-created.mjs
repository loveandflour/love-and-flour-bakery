/*
 * Phone alert for every new website order or message, through Pushover.
 *
 * Netlify runs this function by itself (the file name is the trigger) each
 * time a form submission arrives that its spam filter lets through. It runs
 * alongside the email notification, so if the emails ever stop again
 * (Dec 2026: the shop address got unsubscribed and 32 orders went unseen),
 * the phone still rings.
 *
 * The two keys live only in Netlify, never in this public repo:
 *   Project configuration → Environment variables
 *   PUSHOVER_APP_TOKEN  (starts with "a", from the Application on pushover.net)
 *   PUSHOVER_USER_KEY   (starts with "u", shown in the Pushover app)
 * Without them this does nothing, so preview deploys and local builds stay quiet.
 *
 * A failure here never affects the customer: the submission is already
 * saved by the time this runs.
 */

const API = 'https://api.pushover.net/1/messages.json';
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const digits = (p) => String(p || '').replace(/[^\d+]/g, '');

function cakeAlert(d) {
  const name = (d['Name'] || '').trim() || 'Someone';
  // The page script writes a plain-English summary; its first line is a header.
  const summary = String(d['Order summary'] || '').split('\n').slice(1).join('\n').trim();
  const fallback = [
    d['Flavor'] && `Flavor: ${d['Flavor']}`,
    d['Date needed'] && `Needed: ${d['Date needed']} ${d['Pickup time'] || ''}`.trim(),
    d['Phone'] && `Phone: ${d['Phone']}`,
  ].filter(Boolean).join('\n');
  return {
    title: `New cake order: ${name}`,
    message: summary || fallback || 'Open Netlify to see the order.',
    phone: d['Phone'],
    name,
    priority: 1, // high: rings even during the phone's quiet hours
  };
}

function contactAlert(d) {
  const name = (d.name || '').trim() || 'Someone';
  const lines = [d.message && String(d.message).trim(), d.phone && `Phone: ${d.phone}`, d.email && `Email: ${d.email}`];
  return {
    title: `New message from ${name}`,
    message: lines.filter(Boolean).join('\n\n') || 'Open Netlify to see the message.',
    phone: d.phone,
    name,
    priority: 0,
  };
}

export const handler = async (event) => {
  const token = process.env.PUSHOVER_APP_TOKEN;
  const user = process.env.PUSHOVER_USER_KEY;
  if (!token || !user) return { statusCode: 200, body: 'Pushover not configured' };

  let payload;
  try { ({ payload } = JSON.parse(event.body)); } catch { return { statusCode: 200, body: 'bad body' }; }
  const form = payload?.form_name;
  const d = payload?.data || {};
  const alert = form === 'cake-order' ? cakeAlert(d) : form === 'contact' ? contactAlert(d) : null;
  if (!alert) return { statusCode: 200, body: `skip ${form}` };

  const body = new URLSearchParams({
    token, user,
    title: clip(alert.title, 250),
    message: clip(alert.message, 1024),
    priority: String(alert.priority),
  });
  const tel = digits(alert.phone);
  if (tel) { body.set('url', `tel:${tel}`); body.set('url_title', clip(`Call ${alert.name}`, 100)); }

  try {
    const res = await fetch(API, { method: 'POST', body });
    if (!res.ok) console.error('Pushover', res.status, await res.text());
  } catch (err) {
    console.error('Pushover request failed', err);
  }
  return { statusCode: 200, body: 'ok' };
};
