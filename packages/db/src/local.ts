import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { connect } from './connect.js';
import { migrate } from './migrate.js';

/** Starts a real Postgres server in a folder, for development and tests. */
export async function startLocalPostgres(dir: string, supabaseDir: string, port?: number) {
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const at = port ?? (await freePort());
  const server = new EmbeddedPostgres({
    databaseDir: join(dir, 'pg'),
    port: at,
    user: 'postgres',
    password: 'postgres',
    persistent: true,
    postgresFlags: ['-c', 'listen_addresses=127.0.0.1', '-c', 'fsync=off'],
    onLog: () => undefined,
    onError: () => undefined,
  });
  if (!existsSync(join(dir, 'pg/PG_VERSION'))) await server.initialise();
  await server.start();
  const admin = connect(`postgres://postgres:postgres@127.0.0.1:${at}/postgres`, 2);
  await migrate(admin, supabaseDir, { shim: true });
  // The same limited role as in production, so a missing right shows up here first.
  const url = `postgres://vkscope_app:local@127.0.0.1:${at}/postgres`;
  const db = connect(url);
  return {
    url,
    db,
    /** Superuser, for tests that reset the data. */
    admin,
    stop: async () => {
      await db.end();
      await admin.end();
      await server.stop();
    },
  };
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer().once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => resolve(port));
    });
  });
