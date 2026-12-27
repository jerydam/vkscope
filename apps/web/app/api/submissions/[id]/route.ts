import { db } from '@/lib/server';

/** Progress of one build, for the page that waits for it. Not part of the public API. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) return Response.json({}, { status: 404 });
  const { rows } = await db().query('select status, step from vkscope.submissions where id = $1', [id]);
  return Response.json(rows[0] ?? {}, { status: rows[0] ? 200 : 404, headers: { 'cache-control': 'no-store' } });
}
