import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { Manifest, RebuildResult } from '@vkscope/core';
import { enqueue, importCensus, loadPublicReport, type Db } from '@vkscope/db';
import { startLocalPostgres } from '@vkscope/db/local';
import type { Census } from '@vkscope/stellar';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { runOne } from '../src/work.js';

const root = join(import.meta.dirname, '../../..');
const dir = mkdtempSync(join(tmpdir(), 'vkscope-verifier-'));
const manifest = JSON.parse(readFileSync(join(root, 'docs/examples/loot.vkscope.json'), 'utf8')) as Manifest;
let pg: Awaited<ReturnType<typeof startLocalPostgres>>;
let db: Db;
beforeAll(async () => {
  pg = await startLocalPostgres(dir, join(root, 'supabase'));
  db = pg.db;
  const census = JSON.parse(gunzipSync(readFileSync(join(root, 'data/census-mainnet.json.gz'))).toString()) as Census;
  await importCensus(db, { ...census, rows: census.rows.filter((r) => r.report.contract === manifest.contract) });
}, 60_000);
afterAll(async () => {
  await pg.stop();
  rmSync(dir, { recursive: true, force: true });
});

const KEY = 'cae29e23988ff74f';
const result = (keyHash: string, contributions: RebuildResult['contributions']): RebuildResult => ({
  manifest, keyHash, problem: null, contributions, ptauName: 'Hermez', fromRepository: true, versions: {}, steps: [{ name: 'x', command: 'x', code: 0, log: 'y'.repeat(50_000) }],
}); // prettier-ignore
async function submit(build: () => Promise<RebuildResult>) {
  const { rows } = await db.query<{ id: string }>(
    'insert into vkscope.submissions (network, contract_id, manifest) values ($1, $2, $3) returning id',
    [manifest.network, manifest.contract, JSON.stringify(manifest)],
  );
  const id = rows[0]!.id;
  await enqueue(db, 'rebuild', { submissionId: id }, { maxAttempts: 2 });
  await runOne(db, { tools: '', build });
  return id;
}
const row = async (id: string) =>
  (await db.query('select status, step, withheld, result from vkscope.submissions where id = $1', [id]))
    .rows[0] as Record<string, unknown>;
const vks005 = async () => {
  const v = await loadPublicReport(db, manifest.network, manifest.contract);
  if (!v || 'underReview' in v) throw new Error('no report');
  return v.report.checks.find((c) => c.id === 'VKS005')!;
};

it('does not let a wrong submission change the report, and applies a matching one', async () => {
  const key = (await loadPublicReport(db, manifest.network, manifest.contract))! as {
    report: { keys: { hash: string }[] };
  };
  const hash = key.report.keys.find((k) => k.hash.startsWith(KEY))!.hash;
  await submit(async () => result('0'.repeat(64), null));
  expect((await vks005()).status).toBe('unknown');
  const id = await submit(async () => result(hash, [{ name: 'a', beacon: false }]));
  expect(await row(id)).toMatchObject({ status: 'done', withheld: false });
  expect(await vks005()).toMatchObject({ status: 'proven', finding: 'expected' });
  expect(JSON.stringify((await row(id))['result']).length).toBeLessThan(25_000);
});

it('says a worker failure is ours and hides the reason', async () => {
  const id = await submit(() => Promise.reject(new Error('connect ECONNREFUSED 10.0.0.4')));
  expect(await row(id)).toMatchObject({ status: 'queued' });
  await db.query('update vkscope_private.jobs set run_at = now()');
  await runOne(db, { tools: '', build: () => Promise.reject(new Error('connect ECONNREFUSED 10.0.0.4')) });
  const r = await row(id);
  expect(r['status']).toBe('failed');
  expect(JSON.stringify(r)).not.toContain('10.0.0.4');
});

it('withholds a build of a contract under review', async () => {
  await db.query(
    `insert into vkscope_private.reviews (network, contract_id, source, report) select network, id, 'ledger', report from vkscope.contracts`,
  );
  await db.query(`update vkscope.contracts set under_review = true, report = '{"underReview": true}'`);
  const id = await submit(async () => result('0'.repeat(64), null));
  expect(await row(id)).toMatchObject({ status: 'done', withheld: true });
});
