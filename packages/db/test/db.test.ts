import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { cleanText, type Report } from '@vkscope/core';
import type { Census } from '@vkscope/stellar';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as d from '../src/index.js';
import { startLocalPostgres } from '../src/local.js';

const root = join(import.meta.dirname, '../../..');
const dir = mkdtempSync(join(tmpdir(), 'vkscope-db-'));
let pg: Awaited<ReturnType<typeof startLocalPostgres>>;
let db: d.Db;
const census = JSON.parse(gunzipSync(readFileSync(join(root, 'data/census-mainnet.json.gz'))).toString()) as Census;
const sample = census.rows.find((r) => r.archival === 'live' && r.report.keys.length > 0 && r.report.classification.kind === 'groth16-verifier')!; // prettier-ignore
const id = sample.report.contract!;

beforeAll(async () => {
  pg = await startLocalPostgres(dir, join(root, 'supabase'));
  db = pg.db;
}, 60_000);
afterAll(async () => {
  await pg.stop();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(async () => {
  await pg.admin.query(`do $$ begin set local session_replication_role = replica;
    delete from vkscope.deliveries; delete from vkscope.watches; delete from vkscope.events; delete from vkscope.contract_keys;
    delete from vkscope.contracts; delete from vkscope.submissions; delete from vkscope.census_runs; delete from auth.users;
    delete from vkscope_private.jobs; delete from vkscope_private.reviews; delete from vkscope_private.rate_limits; end $$`);
});

const observe = (ledger: number, change: (r: Report) => void = () => undefined, more: Partial<d.Observation> = {}) => {
  const report = structuredClone(sample.report);
  report.ledger = ledger;
  change(report);
  return d.transaction(db, (q) =>
    d.saveObservation(q, { ...sample, report, source: 'census', lastModified: ledger, ...more }),
  );
};
const critical = (r: Report) => {
  const c = r.checks.find((x) => x.id === 'VKS002')!;
  Object.assign(c, { status: 'proven', finding: 'critical', summary: 'SECRET-DETAIL' });
};
const everythingPublic = async () =>
  JSON.stringify(
    await d.as(db, null, async (q) => [
      (await q.query('select * from vkscope.contracts')).rows,
      (await q.query('select * from vkscope.contract_keys')).rows,
      (await q.query('select * from vkscope.events')).rows,
    ]),
  );
const user = async (email: string) =>
  (await db.query<{ id: string }>('insert into auth.users (email) values ($1) returning id', [email])).rows[0]!.id;

describe('history', () => {
  it('imports the real mainnet census once', async () => {
    expect(await d.importCensus(db, census)).toBe(census.rows.length);
    expect(await d.importCensus(db, census)).toBe(0);
    const { rows } = await db.query(
      `select count(*) n from vkscope.contracts where archival = 'live' and kind = any($1)`,
      [['groth16-verifier', 'ultrahonk-verifier', 'risc0-verifier']],
    );
    expect(rows[0]).toEqual({ n: 29 });
    // The page must show when the data was read, not when it was imported.
    const seen = await db.query('select distinct checked_at from vkscope.contracts');
    expect(seen.rows).toEqual([{ checked_at: new Date(census.takenAt) }]);
    const named = await db.query(`select count(*) n from vkscope.contracts where source_repo like 'github:%'`);
    expect(Number(named.rows[0]!.n)).toBeGreaterThan(4);
  });
  it('records each kind of change with its ledger range', async () => {
    expect(await observe(100)).toEqual(['first-seen']);
    expect(await observe(200)).toEqual([]);
    expect(await observe(300, (r) => (r.keys[0]!.hash = 'ab'.repeat(32)), { lastModified: 250 })).toEqual(['key']);
    expect(await observe(400, (r) => ((r.keys[0]!.hash = 'ab'.repeat(32)), (r.wasmHash = 'cd'.repeat(32))))).toEqual([
      'code',
    ]);
    const { rows } = await db.query('select kind, from_ledger, to_ledger from vkscope.events order by id');
    expect(rows[1]).toEqual({ kind: 'key', from_ledger: 201, to_ledger: 250 });
  });
  it('ignores an older snapshot', async () => {
    await observe(500);
    expect(await observe(400, (r) => (r.wasmHash = 'cd'.repeat(32)))).toEqual([]);
  });
  it('does not report a persistent key as removed when RPC cannot list it', async () => {
    await observe(100, (r) => r.keys.forEach((k) => (k.location = 'persistent')));
    expect(await observe(200, (r) => (r.keys = []), { source: 'rpc' })).toEqual([]);
    expect((await db.query('select 1 from vkscope.contract_keys')).rowCount).toBeGreaterThan(0);
  });
  it('cannot be edited, even by the server', async () => {
    await observe(100);
    await expect(db.query('update vkscope.events set to_ledger = 1000')).rejects.toThrow('append-only');
    await expect(db.query('delete from vkscope.events')).rejects.toThrow('append-only');
    await expect(db.query('truncate vkscope.events cascade')).rejects.toThrow('append-only');
  });
});

describe('private review of critical mainnet findings', () => {
  it('keeps every detail out of public tables, also after the problem is fixed', async () => {
    await observe(100, critical);
    const hash = sample.report.keys[0]!.hash;
    let shown = await everythingPublic();
    expect(shown).toContain('underReview');
    for (const secret of ['SECRET-DETAIL', 'VKS002', hash]) expect(shown).not.toContain(secret);
    expect((await db.query('select 1 from vkscope_private.reviews')).rowCount).toBe(1);
    expect((await db.query(`select 1 from vkscope_private.jobs where kind = 'notify-review'`)).rowCount).toBe(1);
    await observe(200, (r) => Object.assign(r, JSON.parse(JSON.stringify(r).replaceAll(hash, '1'.repeat(64)))));
    shown = await everythingPublic();
    expect(shown).not.toContain(hash);
    expect(shown).toContain('withheld');
  });
  it('publishes after review, but withholds a new critical key', async () => {
    await observe(100, critical);
    await db.query(`update vkscope_private.reviews set state = 'cleared'`);
    await observe(200, critical);
    expect(await everythingPublic()).toContain('SECRET-DETAIL');
    await observe(
      300,
      (r) => (critical(r), r.checks.forEach((c) => c.id === 'VKS002' && (c.keyHash = 'ee'.repeat(32)))),
    );
    expect(await everythingPublic()).not.toContain('ee'.repeat(32));
  });
  it('shows testnet findings', async () => {
    await observe(100, (r) => ((r.network = 'testnet'), critical(r)));
    expect(await everythingPublic()).toContain('SECRET-DETAIL');
  });
});

describe('row level security', () => {
  const watch = (who: string | null, owner: string) =>
    d.as(db, who, (q) => q.query(`insert into vkscope.watches (user_id, network, contract_id, channel) values ($1, 'mainnet', $2, 'email')`, [owner, id])); // prettier-ignore

  it('gives visitors public data only', async () => {
    await observe(100);
    for (const t of ['watches', 'deliveries'])
      await expect(d.as(db, null, (q) => q.query(`select * from vkscope.${t}`))).rejects.toThrow('permission denied');
    for (const t of ['reviews', 'jobs', 'corrections', 'cursors', 'rate_limits'])
      await expect(d.as(db, null, (q) => q.query(`select * from vkscope_private.${t}`))).rejects.toThrow(
        'permission denied',
      );
    await expect(d.as(db, null, (q) => q.query('select result from vkscope.submissions'))).rejects.toThrow(
      'permission denied',
    );
    await expect(d.as(db, null, (q) => q.query('delete from vkscope.contracts'))).rejects.toThrow('permission denied');
  });
  it('separates users from each other', async () => {
    await observe(100);
    const [a, b] = [await user('a@example.org'), await user('b@example.org')];
    await watch(a, a);
    await expect(watch(b, a)).rejects.toThrow('row-level security');
    await expect(watch(null, a)).rejects.toThrow('permission denied');
    const seen = (who: string) => d.as(db, who, async (q) => (await q.query('select * from vkscope.watches')).rowCount);
    expect([await seen(a), await seen(b)]).toEqual([1, 0]);
    expect((await d.as(db, b, (q) => q.query('delete from vkscope.watches'))).rowCount).toBe(0);
    await expect(d.as(db, a, (q) => q.query('update vkscope.watches set user_id = $1', [b]))).rejects.toThrow(
      'permission denied',
    );
    for (const t of ['vkscope_private.reviews', 'vkscope_private.jobs', 'auth.users'])
      await expect(d.as(db, a, (q) => q.query(`select * from ${t}`))).rejects.toThrow('permission denied');
    await db.query('delete from auth.users where id = $1', [a]);
    expect((await db.query('select 1 from vkscope.watches')).rowCount).toBe(0);
  });
  it('enables it on every table', async () => {
    const { rows } = await db.query(
      `select oid::regclass::text t from pg_class where relkind = 'r' and relnamespace in ('vkscope'::regnamespace, 'vkscope_private'::regnamespace) and not relrowsecurity`,
    );
    expect(rows).toEqual([]);
  });
  it('keeps our role out of another application in the same database', async () => {
    const { rows } = await db.query<{ me: string }>('select current_user me');
    expect(rows[0]!.me).toBe('vkscope_app');
    for (const q of [
      'select * from public.other_application',
      'create table public.x (a int)',
      'create schema x',
      'set role postgres',
    ])
      // prettier-ignore
      await expect(db.query(q), q).rejects.toThrow('permission denied');
    const reach = await db.query(
      `select c.oid::regclass::text t from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where c.relkind in ('r', 'v') and n.nspname not in ('vkscope', 'vkscope_private', 'pg_catalog', 'information_schema')
          and has_table_privilege(c.oid, 'select, insert, update, delete')`,
    );
    expect(reach.rows).toEqual([{ t: 'auth.users' }]);
  });
  it('limits a user to 25 contracts, also with requests at the same time', async () => {
    const a = await user('a@example.org');
    const ids = census.rows.slice(0, 30).map((r) => r.report.contract!);
    await d.importCensus(db, { ...census, rows: census.rows.slice(0, 30) });
    const tries = await Promise.allSettled(
      ids.map((c) => d.as(db, a, (q) => q.query(`insert into vkscope.watches (user_id, network, contract_id, channel) values ($1, 'mainnet', $2, 'email')`, [a, c]))), // prettier-ignore
    );
    expect(tries.filter((t) => t.status === 'fulfilled')).toHaveLength(25);
  });
});

describe('job queue', () => {
  it('gives each job to one worker', async () => {
    for (let i = 0; i < 20; i++) await d.enqueue(db, 'x', { i });
    const got = await Promise.all(Array.from({ length: 30 }, () => d.take(db, ['x'], 60)));
    const ids = got.filter((j) => j).map((j) => j!.id);
    expect(ids).toHaveLength(20);
    expect(new Set(ids).size).toBe(20);
  });
  it('adds a job once, retries later and then gives up', async () => {
    expect(await d.enqueue(db, 'x', {}, { dedupe: 'k', maxAttempts: 2 })).toBe(true);
    expect(await d.enqueue(db, 'x', {}, { dedupe: 'k' })).toBe(false);
    expect(await d.fail(db, (await d.take(db, ['x'], 60))!, 'no')).toBe(true);
    expect(await d.take(db, ['x'], 60)).toBeNull();
    await db.query('update vkscope_private.jobs set run_at = now()');
    expect(await d.fail(db, (await d.take(db, ['x'], 60))!, 'no')).toBe(false);
    expect((await db.query('select status from vkscope_private.jobs')).rows).toEqual([{ status: 'failed' }]);
  });
  it('hands on the job of a worker that died, up to the limit', async () => {
    await d.enqueue(db, 'x', {}, { maxAttempts: 2 });
    for (const attempts of [1, 2]) {
      expect(await d.take(db, ['x'], 60)).toMatchObject({ attempts });
      expect(await d.take(db, ['x'], 60)).toBeNull();
      await db.query(`update vkscope_private.jobs set locked_until = now() - interval '1 second'`);
    }
    expect(await d.take(db, ['x'], 60)).toBeNull();
    expect((await db.query('select status from vkscope_private.jobs')).rows).toEqual([{ status: 'failed' }]);
  });
  it('waits longer after each failure', () => {
    expect([1, 2, 3, 9].map((n) => d.backoffSeconds(n, 0.5))).toEqual([30, 120, 480, 21_600]);
  });
});

it('limits requests without storing the address', async () => {
  const hit = () => d.allow(db, 'api', '203.0.113.7', 3, 3600, 'secret');
  expect([await hit(), await hit(), await hit(), await hit()].map((r) => r.ok)).toEqual([true, true, true, false]);
  expect(JSON.stringify((await db.query('select * from vkscope_private.rate_limits')).rows)).not.toContain(
    '203.0.113.7',
  );
});

it('makes text from contracts safe to print', () => {
  expect(cleanText('alpha')).toBe('alpha');
  expect(cleanText('al\u0000pha\u202e`x`\n')).toBe('al\ufffdpha\ufffd\ufffdx\ufffd\ufffd');
});

it('never sends a password to another machine without TLS', () => {
  const url = 'postgres://u:p@db.example.org/x';
  expect(() => d.tls(url, undefined)).toThrow('DATABASE_CA');
  expect(() => d.tls(`${url}?sslmode=require`, undefined)).toThrow('DATABASE_CA');
  expect(() => d.tls(`${url}?sslmode=disable`, 'pem')).toThrow('sslmode');
  expect(d.tls(url, 'a\\nb')).toEqual({ ssl: { ca: 'a\nb' } });
  expect(d.tls('postgres://u:p@127.0.0.1:1/x', undefined)).toEqual({});
});
