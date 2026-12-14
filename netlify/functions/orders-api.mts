// Vanessa's orders and messages (the private page at /orders).
//   GET    /api/orders                    all of them, newest first
//   GET    /api/orders.csv?kind=cake      a spreadsheet (kind=message for messages)
//   PATCH  /api/orders/item/:id           {status?, notes?}
//   DELETE /api/orders/item/:id
//   POST   /api/orders/import             a Netlify Forms CSV export, as text
import type { Config, Context } from '@netlify/functions';
import { fail, guard, json, PRIVATE_HEADERS, readJson } from '../lib/http';
import { deletePhotos, importCsv, isId, listOrders, orderStore, STATUSES, type Order } from '../lib/orders';

export default async (req: Request, context: Context) => {
  const url = new URL(req.url);
  const id = context.params?.id;

  if (req.method === 'GET') {
    const denied = await guard(req);
    if (denied) return denied;
    const all = await listOrders();
    if (url.pathname.endsWith('.csv')) return csv(all, url.searchParams.get('kind') === 'message' ? 'message' : 'cake');
    return json({ orders: all });
  }

  const denied = await guard(req, { write: true });
  if (denied) return denied;

  if (req.method === 'POST' && url.pathname.endsWith('/import')) {
    const body = await req.text();
    if (body.length > 3_000_000) return fail(413, 'That file is too big.');
    const result = await importCsv(body);
    return result.error ? fail(400, result.error) : json(result);
  }

  if (!isId(id)) return fail(400, 'Unknown order.');
  const store = orderStore();
  const current = (await store.get(id, { type: 'json' })) as Order | null;
  if (!current) return fail(404, 'That order is gone.');

  if (req.method === 'DELETE') {
    await deletePhotos(current);
    await store.delete(id);
    return json({ ok: true });
  }

  if (req.method === 'PATCH') {
    const body = await readJson<{ status?: unknown; notes?: unknown }>(req, 20_000);
    if (!body) return fail(400, 'Something went wrong. Try again.');
    const next = { ...current };
    if (body.status !== undefined) {
      if (typeof body.status !== 'string' || !STATUSES[current.kind].includes(body.status)) return fail(400, 'Unknown status.');
      next.status = body.status;
    }
    if (body.notes !== undefined) {
      if (typeof body.notes !== 'string' || body.notes.length > 5000) return fail(400, 'Notes are too long.');
      next.notes = body.notes;
    }
    await store.setJSON(id, next);
    return json({ order: next });
  }

  return fail(405, 'Not allowed.');
};

const LABEL: Record<string, string> = {
  new: 'New', called: 'Called', confirmed: 'Confirmed', done: 'Picked up', cancelled: 'Cancelled', replied: 'Replied',
};

function cakeName(f: Record<string, string>) {
  return f.Flavor === 'Something else' ? `Custom: ${f['Custom flavor'] || ''}`.trim() : f.Flavor;
}
function cakeSize(f: Record<string, string>) {
  if (f.Shape === 'Round') return `${f['Round size'] || ''} round${f.Height === 'Double height' ? ', double height' : ''}`.trim();
  if (f.Shape?.startsWith('Sheet')) return f['Sheet size'];
  if (f.Shape === 'Custom shape') return `Custom shape: ${f['Custom shape'] || ''}`.trim();
  return f.Shape;
}
const estimate = (f: Record<string, string>) => /Estimate: (.+)/.exec(f['Order summary'] || '')?.[1]?.trim();

function csv(all: Order[], kind: 'cake' | 'message') {
  const rows = all.filter((o) => o.kind === kind);
  const cols: [string, (o: Order) => string | undefined][] =
    kind === 'cake'
      ? [
          ['Needed', (o) => o.fields['Date needed']],
          ['Pickup time', (o) => o.fields['Pickup time']],
          ['Status', (o) => LABEL[o.status] ?? o.status],
          ['Name', (o) => o.fields.Name],
          ['Phone', (o) => o.fields.Phone],
          ['Email', (o) => o.fields.Email],
          ['Cake', (o) => cakeName(o.fields)],
          ['Size', (o) => cakeSize(o.fields)],
          ['Serves', (o) => o.fields['People to serve']],
          ['Estimate', (o) => estimate(o.fields)],
          ['Writing on the cake', (o) => o.fields['Writing on the cake']],
          ['Decoration ideas', (o) => o.fields['Decoration ideas']],
          ['Decoration details', (o) => o.fields['Decoration details']],
          ['Their notes', (o) => o.fields['Other notes']],
          ['Photos', (o) => String(o.photos.length || '')],
          ['Sent', (o) => o.createdAt],
          ['Your notes', (o) => o.notes],
        ]
      : [
          ['Sent', (o) => o.createdAt],
          ['Status', (o) => LABEL[o.status] ?? o.status],
          ['Name', (o) => o.fields.name],
          ['Phone', (o) => o.fields.phone],
          ['Email', (o) => o.fields.email],
          ['Message', (o) => o.fields.message],
          ['Your notes', (o) => o.notes],
        ];
  // quote everything; neutralise cells a spreadsheet would run as a formula
  const cell = (v = '') => `"${(/^[=+\-@\t\r]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`;
  const lines = [cols.map(([h]) => cell(h)).join(','), ...rows.map((o) => cols.map(([, f]) => cell(f(o))).join(','))];
  const day = new Date().toISOString().slice(0, 10);
  return new Response('﻿' + lines.join('\r\n'), {
    headers: {
      ...PRIVATE_HEADERS,
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="love-and-flour-${kind === 'cake' ? 'cake-orders' : 'messages'}-${day}.csv"`,
    },
  });
}

export const config: Config = {
  path: ['/api/orders', '/api/orders.csv', '/api/orders/import', '/api/orders/item/:id'],
  method: ['GET', 'POST', 'PATCH', 'DELETE'],
};
