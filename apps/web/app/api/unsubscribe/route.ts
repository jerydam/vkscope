import type { NextRequest } from 'next/server';
import { checkUnsubscribe } from '@vkscope/notify';
import { db, secret } from '@/lib/server';

/** One-click unsubscribe (RFC 8058): mail programs send a POST, with no page and no cookies. */
export async function POST(request: NextRequest) {
  const [id, token] = ['watch', 'token'].map((n) => request.nextUrl.searchParams.get(n) ?? '') as [string, string];
  if (!/^[0-9a-f-]{36}$/.test(id) || !checkUnsubscribe(id, token, secret())) return new Response(null, { status: 400 });
  await db().query('delete from vkscope.watches where id = $1', [id]);
  return new Response(null, { status: 200 });
}
