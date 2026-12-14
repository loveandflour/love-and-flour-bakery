// GET /api/orders/photo/:id/:n  a customer's inspiration photo, for the logged-in
// orders page only. The first view copies it from Netlify's upload into Blobs,
// so it keeps working even if Netlify's link stops.
import type { Config, Context } from '@netlify/functions';
import { fail, guard, PRIVATE_HEADERS } from '../lib/http';
import { getPhoto, isId, orderStore, type Order } from '../lib/orders';

export default async (req: Request, context: Context) => {
  const denied = await guard(req);
  if (denied) return denied;
  const { id, n } = context.params ?? {};
  const i = Number(n);
  if (!isId(id) || !Number.isInteger(i) || i < 0 || i > 2) return fail(400, 'Unknown photo.');

  const order = (await orderStore().get(id, { type: 'json' })) as Order | null;
  const photo = order && (await getPhoto(order, i));
  if (!photo) return fail(404, "That photo couldn't be loaded.");
  return new Response(photo.data, {
    headers: {
      ...PRIVATE_HEADERS,
      'Cache-Control': 'private, max-age=86400',
      'Content-Type': photo.type,
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  });
};

export const config: Config = { path: '/api/orders/photo/:id/:n', method: 'GET' };
