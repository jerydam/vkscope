import type { NextRequest } from 'next/server';
import { CONTRACT, HASH } from '@/lib/api';
import { db } from '@/lib/server';

const go = (path: string) => new Response(null, { status: 303, headers: { location: path } });

/** Sends a contract ID or key hash to its page, and anything else to the explorer. */
export async function GET(request: NextRequest) {
  const q = (request.nextUrl.searchParams.get('q') ?? '').trim();
  const id = q.toUpperCase();
  if (CONTRACT.test(id)) {
    const { rows } = await db().query<{ network: string }>(
      'select network from vkscope.contracts where id = $1 order by network limit 1',
      [id],
    );
    return go(`/contract/${rows[0]?.network ?? 'mainnet'}/${id}`);
  }
  const hash = q.toLowerCase().replace(/^0x/, '');
  if (HASH.test(hash)) return go(`/key/${hash}`);
  return go(`/explorer?archival=all&kind=all&q=${encodeURIComponent(q)}`);
}
