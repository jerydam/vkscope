import pg from 'pg';

// bigint columns hold ledger numbers and counts, all far below 2^53.
pg.types.setTypeParser(20, Number);

export type Db = pg.Pool;
export type Queryable = Pick<pg.PoolClient, 'query'>;

export const connect = (url: string, max = 10): Db =>
  new pg.Pool({ connectionString: url, max, statement_timeout: 15_000, connectionTimeoutMillis: 10_000 });

export async function transaction<T>(db: Db, run: (q: Queryable) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query('begin');
    const result = await run(client);
    await client.query('commit');
    return result;
  } catch (e) {
    await client.query('rollback').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

/** Runs queries with the rights of a visitor, or of one signed-in user, so row level security applies. */
export const as = <T>(db: Db, userId: string | null, run: (q: Queryable) => Promise<T>): Promise<T> =>
  transaction(db, async (q) => {
    const claims = userId ? { sub: userId, role: 'authenticated' } : { role: 'anon' };
    await q.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
    await q.query(userId ? 'set local role authenticated' : 'set local role anon');
    return run(q);
  });
