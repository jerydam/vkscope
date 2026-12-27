import { createHash } from 'node:crypto';
import type { Db } from './connect.js';

/**
 * Counts a request in a fixed window. The caller's address is stored only as a hash with a secret and the date,
 * so it cannot be linked between days.
 */
export async function allow(db: Db, action: string, who: string, limit: number, seconds: number, secret: string) {
  const day = new Date().toISOString().slice(0, 10);
  const bucket = `${action}:${createHash('sha256').update(`${secret}|${day}|${who}`).digest('hex').slice(0, 32)}`;
  const { rows } = await db.query<{ hits: number; reset: number }>(
    `insert into vkscope_private.rate_limits as r values ($1, to_timestamp(floor(extract(epoch from now()) / $2) * $2), 1)
      on conflict (bucket, window_start) do update set hits = r.hits + 1
      returning hits, ceil(extract(epoch from window_start) + $2 - extract(epoch from now()))::int as reset`,
    [bucket, seconds],
  );
  const { hits, reset } = rows[0]!;
  return { ok: hits <= limit, limit, remaining: Math.max(0, limit - hits), reset };
}
export const pruneLimits = (db: Db) =>
  db.query(`delete from vkscope_private.rate_limits where window_start < now() - interval '2 days'`);
