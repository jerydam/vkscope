// Runs everything on this machine: database, website, indexer and build worker. Usage: pnpm local
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { importCensus } from '@vkscope/db';
import { startLocalPostgres } from '@vkscope/db/local';

const root = resolve(import.meta.dirname, '..');
const dir = resolve(process.env.LOCAL_DIR ?? join(root, '.local'));
const port = process.env.WEB_PORT ?? '3000';
mkdirSync(dir, { recursive: true });
const secretFile = join(dir, 'secret');
if (!existsSync(secretFile)) writeFileSync(secretFile, randomBytes(32).toString('hex'), { mode: 0o600 });

const pg = await startLocalPostgres(
  dir,
  join(root, 'supabase'),
  process.env.PG_PORT ? Number(process.env.PG_PORT) : undefined,
);
for (const name of ['census-mainnet.json.gz', 'census-testnet.json.gz']) {
  const file = [join(root, 'data', name), join(dir, name)].find(existsSync);
  if (!file) continue;
  const census = JSON.parse(gunzipSync(readFileSync(file)).toString());
  const { rowCount } = await pg.db.query('select 1 from vkscope.census_runs where network = $1 and ledger = $2', [
    census.network,
    census.ledger,
  ]);
  if (!rowCount) console.log(`loaded ${census.network}: ${await importCensus(pg.db, census)} contracts`);
}

const env = {
  ...process.env,
  DATABASE_URL: pg.url,
  SITE_URL: `http://localhost:${port}`,
  APP_SECRET: readFileSync(secretFile, 'utf8'),
  LOCAL_MAIL_DIR: join(dir, 'mail'),
  REVIEW_EMAIL: 'review@localhost.test',
  ALLOW_LOCAL_WEBHOOKS: '1',
  PORT: process.env.INDEXER_PORT ?? '8000',
};
const children = [];
let stopping = false;
async function stop(code) {
  if (stopping) return;
  stopping = true;
  for (const c of children) c.kill('SIGTERM');
  await pg.stop();
  process.exit(code);
}
function start(name, command, args, options = {}) {
  const child = spawn(command, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], ...options });
  for (const s of [child.stdout, child.stderr])
    s.on('data', (d) => process.stdout.write(String(d).replace(/^(?=.)/gm, `[${name}] `)));
  // The build worker needs Linux sandboxing. The rest is useful without it.
  child.on('exit', (code) =>
    name === 'verifier'
      ? console.log(`[verifier] stopped (${code}). Circuit builds will wait. See docs/SETUP.md`)
      : void stop(code ?? 1),
  );
  children.push(child);
}
start(
  'web',
  process.execPath,
  [join(root, 'apps/web/node_modules/next/dist/bin/next'), 'start', '-H', 'localhost', '-p', port],
  {
    cwd: join(root, 'apps/web'),
  },
);
if (process.env.NO_INDEXER !== '1') start('indexer', process.execPath, ['apps/indexer/dist/main.js', 'run']);
start('verifier', process.execPath, ['apps/verifier/dist/main.js', '--loop']);
console.log(`site: http://localhost:${port}   sign-in emails: ${join(dir, 'mail')}`);
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => void stop(0));
