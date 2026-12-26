import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { transaction, type Db } from './connect.js';

/** Applies new files from a migrations folder, in name order. Production uses the Supabase CLI instead. */
export async function migrate(db: Db, supabaseDir: string, options: { shim?: boolean } = {}): Promise<string[]> {
  if (options.shim) await db.query(readFileSync(join(supabaseDir, 'local/shim.sql'), 'utf8'));
  await db.query(
    'create schema if not exists local; create table if not exists local.migrations (name text primary key)',
  );
  const done = new Set((await db.query<{ name: string }>('select name from local.migrations')).rows.map((r) => r.name));
  const applied: string[] = [];
  const files = readdirSync(join(supabaseDir, 'migrations')).filter((f) => f.endsWith('.sql')).sort(); // prettier-ignore
  for (const name of files) {
    if (done.has(name)) continue;
    await transaction(db, async (q) => {
      await q.query(readFileSync(join(supabaseDir, 'migrations', name), 'utf8'));
      await q.query('insert into local.migrations values ($1)', [name]);
    });
    applied.push(name);
  }
  return applied;
}
