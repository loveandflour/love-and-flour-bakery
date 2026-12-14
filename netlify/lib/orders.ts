// Orders and messages saved for Vanessa's private page (/orders), in Netlify
// Blobs. Netlify Forms still emails each one and Pushover still rings her
// phone; this is the copy that doesn't depend on any message arriving.
//
// Two sources fill it: the submission-created event (every new submission) and
// an import of a Netlify Forms CSV export (the 32 orders from Nov to Dec 2026
// that never reached her, or anything missed in future).
import { getStore } from '@netlify/blobs';

export type Kind = 'cake' | 'message';

export const STATUSES: Record<Kind, readonly string[]> = {
  cake: ['new', 'called', 'confirmed', 'done', 'cancelled'],
  message: ['new', 'replied', 'done'],
};

/** The cake form's fields (src/pages/order-cakes.astro), with the length kept. */
const CAKE_FIELDS: [string, number][] = [
  ['Order summary', 4000], ['Flavor', 120], ['Custom flavor', 300], ['Shape', 60], ['Round size', 20],
  ['Height', 40], ['Sheet size', 80], ['Custom shape', 300], ['People to serve', 20], ['Decoration ideas', 600],
  ['Writing on the cake', 300], ['Decoration details', 4000], ['Date needed', 20], ['Pickup time', 120],
  ['Name', 200], ['Phone', 60], ['Email', 200], ['Okay to text', 60], ['Other notes', 4000],
];
/** The contact form's fields (src/pages/contact.astro). */
const MESSAGE_FIELDS: [string, number][] = [['name', 200], ['email', 200], ['phone', 60], ['message', 5000]];
const PHOTO_FIELDS = ['Inspiration photo 1', 'Inspiration photo 2', 'Inspiration photo 3'];

export interface Photo {
  name: string;
  /** Netlify's link to the upload; the page copies it into Blobs on first view. */
  url: string;
}

export interface Order {
  id: string;
  kind: Kind;
  createdAt: string;
  status: string;
  notes: string;
  fields: Record<string, string>;
  photos: Photo[];
  source: 'live' | 'import';
}

export const orderStore = () => getStore({ name: 'orders', consistency: 'strong' });
export const photoStore = () => getStore({ name: 'order-photos', consistency: 'strong' });

export const isId = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z0-9_-]{6,64}$/.test(s);
export const kindOf = (formName: unknown): Kind | null =>
  formName === 'cake-order' ? 'cake' : formName === 'contact' ? 'message' : null;

const text = (v: unknown): string =>
  Array.isArray(v) ? v.map(text).filter(Boolean).join(', ') : typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '';

export function pickFields(kind: Kind, data: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [f, max] of kind === 'cake' ? CAKE_FIELDS : MESSAGE_FIELDS) {
    const v = text(data[f]);
    if (v) out[f] = v.slice(0, max);
  }
  return out;
}

/** Photo fields arrive as {filename, url} objects (event) or that object as JSON text (CSV). */
export function pickPhotos(data: Record<string, unknown>): Photo[] {
  const out: Photo[] = [];
  for (const f of PHOTO_FIELDS) {
    let v = data[f];
    if (typeof v === 'string' && v.trim().startsWith('{')) {
      try { v = JSON.parse(v); } catch { v = null; }
    }
    const o = v as { url?: unknown; filename?: unknown } | null;
    if (o && typeof o.url === 'string' && /^https:\/\//.test(o.url)) {
      out.push({ url: o.url.slice(0, 1000), name: typeof o.filename === 'string' ? o.filename.slice(0, 120) : 'photo' });
    }
  }
  return out;
}

const iso = (s: unknown) => (typeof s === 'string' && !isNaN(Date.parse(s)) ? new Date(s).toISOString() : null);

/** Same submission seen twice (live and in an import): same time to the second, same name. */
export const sameKey = (o: Pick<Order, 'createdAt' | 'fields'>) =>
  `${o.createdAt.slice(0, 19)}|${(o.fields.Name || o.fields.name || '').toLowerCase().replace(/\s+/g, ' ').trim()}`;

export function fromSubmission(payload: Record<string, unknown>): Order | null {
  const data = (payload.data ?? {}) as Record<string, unknown>;
  const kind = kindOf(payload.form_name ?? data['form-name']);
  if (!kind) return null;
  return {
    id: isId(payload.id) ? payload.id : crypto.randomUUID(),
    kind,
    createdAt: iso(payload.created_at) ?? new Date().toISOString(),
    status: 'new',
    notes: '',
    fields: pickFields(kind, data),
    photos: kind === 'cake' ? pickPhotos(data) : [],
    source: 'live',
  };
}

async function importId(kind: Kind, createdAt: string, name: string) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${kind}|${createdAt}|${name}`)));
  return 'imp-' + Array.from(d.slice(0, 12), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function listOrders(): Promise<Order[]> {
  const store = orderStore();
  const { blobs } = await store.list();
  const all = await Promise.all(blobs.map((b) => store.get(b.key, { type: 'json' }) as Promise<Order | null>));
  return all.filter((o): o is Order => !!o).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Save a new order, never overwriting one that's already there (her status and notes). */
export async function saveNew(order: Order) {
  const store = orderStore();
  if (await store.get(order.id)) return false;
  await store.setJSON(order.id, order);
  return true;
}

// ---------------------------------------------------------------- photos
const PHOTO_MAX = 12 * 1024 * 1024;
const IMAGE = /^image\/(jpeg|png|webp|gif|heic|heif|avif)$/;

/** The stored copy of photo n, fetching it from Netlify the first time. */
export async function getPhoto(order: Order, n: number): Promise<{ data: ArrayBuffer; type: string } | null> {
  const p = order.photos[n];
  if (!p) return null;
  const key = `${order.id}-${n}`;
  const store = photoStore();
  const hit = await store.getWithMetadata(key, { type: 'arrayBuffer' });
  if (hit) return { data: hit.data, type: String(hit.metadata?.type ?? 'image/jpeg') };
  try {
    const res = await fetch(p.url, { redirect: 'follow' });
    const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (!res.ok || !IMAGE.test(type)) return null;
    const data = await res.arrayBuffer();
    if (data.byteLength > PHOTO_MAX) return null;
    await store.set(key, data, { metadata: { type } });
    return { data, type };
  } catch {
    return null;
  }
}

export async function deletePhotos(order: Order) {
  const store = photoStore();
  await Promise.all(order.photos.map((_, n) => store.delete(`${order.id}-${n}`)));
}

// ---------------------------------------------------------------- CSV import
/** RFC 4180: quoted fields may hold commas, quotes ("") and line breaks. */
export function parseCsv(src: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', q = false;
  const s = src.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((v) => v.trim()));
}

export interface ImportResult { kind: Kind | null; added: number; skipped: number; error?: string }

export async function importCsv(csv: string): Promise<ImportResult> {
  const rows = parseCsv(csv);
  if (rows.length < 2) return { kind: null, added: 0, skipped: 0, error: 'That file is empty.' };
  const head = rows[0].map((h) => h.trim());
  const kind: Kind | null = head.includes('Order summary') ? 'cake' : head.includes('message') ? 'message' : null;
  if (!kind || !head.includes('created_at')) {
    return { kind: null, added: 0, skipped: 0, error: "That doesn't look like a Netlify export of the cake-order or contact form." };
  }
  const existing = new Set((await listOrders()).map(sameKey));
  let added = 0, skipped = 0;
  for (const r of rows.slice(1)) {
    const data: Record<string, string> = {};
    head.forEach((h, i) => (data[h] = r[i] ?? ''));
    const createdAt = iso(data.created_at);
    if (!createdAt) { skipped++; continue; }
    const fields = pickFields(kind, data);
    const name = fields.Name || fields.name || '';
    const order: Order = {
      id: await importId(kind, createdAt, name),
      kind, createdAt, status: 'new', notes: '', fields,
      photos: kind === 'cake' ? pickPhotos(data) : [],
      source: 'import',
    };
    if (existing.has(sameKey(order)) || !(await saveNew(order))) { skipped++; continue; }
    existing.add(sameKey(order));
    added++;
  }
  return { kind, added, skipped };
}
