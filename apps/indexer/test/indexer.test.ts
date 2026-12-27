import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StrKey, xdr } from '@stellar/stellar-sdk';
import { sha256 } from '@noble/hashes/sha2.js';
import { hasCritical } from '@vkscope/core';
import { loadPublicReport, saveObservation, transaction, type Db } from '@vkscope/db';
import { startLocalPostgres } from '@vkscope/db/local';
import { verifySignature, type Email } from '@vkscope/notify';
import { codeKey, inspectContract, instanceKey, RpcError, StellarRpc } from '@vkscope/stellar';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runAlerts, type AlertOptions } from '../src/alerts.js';
import { observeCalls } from '../src/calls.js';
import { pollContracts } from '../src/poll.js';

const root = join(import.meta.dirname, '../../..');
const dir = mkdtempSync(join(tmpdir(), 'vkscope-indexer-'));
let pg: Awaited<ReturnType<typeof startLocalPostgres>>;
let db: Db;
beforeAll(async () => {
  pg = await startLocalPostgres(dir, join(root, 'supabase'));
  db = pg.db;
}, 60_000);
afterAll(async () => {
  await pg.stop();
  rmSync(dir, { recursive: true, force: true });
});

/** A small ledger behind a real JSON-RPC client. */
class Ledger {
  sequence = 1000;
  entries = new Map<string, { xdr: string; modified: number; until: number }>();
  mode: 'ok' | 'down' | 'forgetful' | 'empty' = 'ok';
  calls = 0;
  rpc = new StellarRpc('http://rpc.test', { retries: 0, fetch: (_u, init) => this.answer(String(init?.body)) });

  async answer(body: string): Promise<Response> {
    this.calls++;
    if (this.mode === 'down') return new Response('', { status: 503 });
    const { params } = JSON.parse(body) as { params: { keys: string[] } };
    const forget = this.mode === 'empty' || (this.mode === 'forgetful' && this.calls % 2 === 1);
    const entries = forget
      ? []
      : params.keys.flatMap((key) => {
          const e = this.entries.get(key);
          return e ? [{ key, xdr: e.xdr, lastModifiedLedgerSeq: e.modified, liveUntilLedgerSeq: e.until }] : [];
        });
    return Response.json({ jsonrpc: '2.0', id: 1, result: { latestLedger: this.sequence, entries } });
  }
  put(contract: string, wasmFile: string) {
    const wasm = new Uint8Array(readFileSync(join(root, 'fixtures/wasm', wasmFile)));
    const hash = sha256(wasm);
    const save = (key: xdr.LedgerKey, data: xdr.LedgerEntryData) =>
      this.entries.set(key.toXdr('base64'), { xdr: data.toXdr('base64'), modified: this.sequence, until: this.sequence + 10_000 });
    save(codeKey(hash), xdr.LedgerEntryData.contractCode(new xdr.ContractCodeEntry({ ext: xdr.ContractCodeEntryExt.v0(), hash: new xdr.Hash(hash), code: wasm })));
    save(instanceKey(contract), xdr.LedgerEntryData.contractData(new xdr.ContractDataEntry({
      ext: xdr.ExtensionPoint.v0(), contract: xdr.ScAddress.scAddressTypeContract(new xdr.ContractId(StrKey.decodeContract(contract))),
      key: xdr.ScVal.scvLedgerKeyContractInstance(), durability: xdr.ContractDataDurability.fromName('persistent'),
      val: xdr.ScVal.scvContractInstance(new xdr.ScContractInstance({ executable: xdr.ContractExecutable.contractExecutableWasm(new xdr.Hash(hash)), storage: null })),
    })));
  } // prettier-ignore
}

let ledger: Ledger;
let n = 0;
let contract: string;
const mail: Email[] = [];
const options: AlertOptions = { site: 'https://vk.example', secret: 'app', email: async (m) => void mail.push(m), reviewEmail: 'me@example.org', allowLocalWebhooks: true }; // prettier-ignore
const kinds = async () =>
  (
    await db.query<{ kind: string }>('select kind from vkscope.events where contract_id = $1 order by id', [contract])
  ).rows.map((r) => r.kind);

beforeEach(async () => {
  await db.query(
    `update vkscope.contracts set kind = 'none'; delete from vkscope_private.jobs; delete from auth.users`,
  );
  mail.length = 0;
  ledger = new Ledger();
  contract = StrKey.encodeContract(Buffer.alloc(32, ++n));
  ledger.put(contract, 'groth16-bn254-embedded.wasm');
  const report = await inspectContract(ledger.rpc, 'testnet', contract);
  await transaction(db, (q) =>
    saveObservation(q, { report, archival: 'live', lastModified: 1000, storedLinks: [], source: 'census' }),
  );
  ledger.sequence = 1100;
});
const watch = async (channel: 'email' | 'webhook', url: string | null = null) => {
  const u = await db.query<{ id: string }>(`insert into auth.users (email) values ($1) returning id`, [
    `${Math.random()}@example.org`,
  ]);
  await db.query(`insert into vkscope.watches (user_id, network, contract_id, channel, url, secret) values ($1, 'testnet', $2, $3, $4, $5)`, [u.rows[0]!.id, contract, channel, url, url && 'whsec']); // prettier-ignore
};

describe('polling', () => {
  it('reads an unchanged contract cheaply and keeps the history empty', async () => {
    ledger.calls = 0;
    expect(await pollContracts(db, ledger.rpc, 'testnet')).toEqual({ checked: 1, changed: 0 });
    expect(ledger.calls).toBe(1);
    const view = await loadPublicReport(db, 'testnet', contract);
    if (!view || 'underReview' in view) throw new Error('no report');
    const c = view.report.checks.find((x) => x.id === 'VKS008')!;
    expect(view.report.ledger).toBe(1100);
    expect([c.status, c.finding]).toEqual(['proven', 'expected']);
  });
  it('records new code and key', async () => {
    ledger.put(contract, 'groth16-bls12-381-embedded.wasm');
    ledger.sequence = 1200;
    await pollContracts(db, ledger.rpc, 'testnet');
    expect(await kinds()).toEqual(['first-seen', 'key', 'code']);
    const { rows } = await db.query(
      'select from_ledger, to_ledger from vkscope.events where contract_id = $1 order by id desc limit 1',
      [contract],
    );
    expect(rows[0]).toEqual({ from_ledger: 1001, to_ledger: 1100 });
  });
  it('never turns an RPC failure into a change', async () => {
    ledger.put(contract, 'groth16-bls12-381-embedded.wasm');
    ledger.mode = 'down';
    await expect(pollContracts(db, ledger.rpc, 'testnet')).rejects.toThrow(RpcError);
    ledger.mode = 'ok';
    ledger.sequence = 900;
    await pollContracts(db, ledger.rpc, 'testnet');
    expect(await kinds()).toEqual(['first-seen']);
  });
  it('asks again when a node leaves an entry out once', async () => {
    ledger.mode = 'forgetful';
    ledger.calls = 0;
    await pollContracts(db, ledger.rpc, 'testnet');
    expect(await kinds()).toEqual(['first-seen']);
  });
  it('records archiving and restoring', async () => {
    ledger.sequence = 20_000;
    await pollContracts(db, ledger.rpc, 'testnet');
    ledger.sequence = 20_100;
    await pollContracts(db, ledger.rpc, 'testnet');
    expect(await kinds()).toEqual(['first-seen', 'archival']);
    ledger.put(contract, 'groth16-bn254-embedded.wasm');
    ledger.sequence = 20_200;
    await pollContracts(db, ledger.rpc, 'testnet');
    expect(await kinds()).toEqual(['first-seen', 'archival', 'archival']);
  });
});

describe('alerts', () => {
  const change = async () => {
    ledger.put(contract, 'groth16-bls12-381-embedded.wasm');
    ledger.sequence += 100;
    await pollContracts(db, ledger.rpc, 'testnet');
  };
  const retryNow = () => db.query(`update vkscope_private.jobs set run_at = now() where status = 'queued'`);

  it('sends one email for each change to each watcher', async () => {
    await watch('email');
    await watch('email');
    await change();
    await runAlerts(db, options);
    await runAlerts(db, options);
    expect(mail).toHaveLength(4);
    expect(new Set(mail.map((m) => m.idempotencyKey)).size).toBe(4);
    expect(mail[0]!.text).toContain(`https://vk.example/contract/testnet/${contract}`);
  });
  it('does not send twice when a worker stopped after sending', async () => {
    await watch('email');
    await change();
    await runAlerts(db, options);
    await db.query(`update vkscope_private.jobs set status = 'queued', run_at = now()`);
    await runAlerts(db, options);
    expect(mail).toHaveLength(2);
  });
  it('signs webhooks, and retries until the server answers', async () => {
    let failures = 2;
    const got: { body: string; header: string }[] = [];
    const s = createServer((req, res) => {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        if (failures-- > 0) return res.writeHead(500).end();
        got.push({ body, header: String(req.headers['x-vkscope-signature']) });
        res.writeHead(204).end();
      });
    });
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    await watch('webhook', `http://127.0.0.1:${(s.address() as AddressInfo).port}/`);
    await change();
    await runAlerts(db, options);
    expect(got).toHaveLength(0);
    await retryNow();
    await runAlerts(db, options);
    expect(got).toHaveLength(2);
    expect(verifySignature('whsec', got[0]!.header, got[0]!.body, Date.now() / 1000)).toBe(true);
    expect(JSON.parse(got[0]!.body)).toMatchObject({ type: 'contract.key', contract });
    s.close();
  });
  it('gives up at once on a private address, and records why', async () => {
    await watch('webhook', 'https://169.254.169.254/latest');
    await change();
    await runAlerts(db, { ...options, allowLocalWebhooks: false });
    const { rows } = await db.query('select status, detail from vkscope.deliveries');
    expect(rows).toEqual(Array(2).fill({ status: 'failed', detail: 'The URL must point to a public server' }));
  });
  it('announces a private review without any detail', async () => {
    const report = await inspectContract(ledger.rpc, 'testnet', contract);
    Object.assign(
      report.checks.find((c) => c.id === 'VKS002')!,
      { status: 'proven', finding: 'critical' },
    );
    expect(hasCritical(report)).toBe(true);
    await transaction(db, (q) =>
      saveObservation(q, {
        report: { ...report, network: 'mainnet' },
        archival: 'live',
        lastModified: 1,
        storedLinks: [],
        source: 'census',
      }),
    );
    await runAlerts(db, options);
    expect(mail.map((m) => m.to)).toEqual(['me@example.org']);
    expect(JSON.stringify(mail)).not.toContain(contract);
    expect(await loadPublicReport(db, 'mainnet', contract)).toMatchObject({ underReview: true });
  });
});

it('counts observed calls once and continues where it stopped', async () => {
  const usdc = 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75';
  const report = await inspectContract(ledger.rpc, 'testnet', contract);
  await transaction(db, (q) =>
    saveObservation(q, {
      report: { ...report, network: 'mainnet', contract: usdc },
      archival: 'live',
      lastModified: 1,
      storedLinks: [],
      source: 'census',
    }),
  );
  await db.query(`insert into vkscope.census_runs (network, ledger, coverage) values ('mainnet', 66192566, '{}')`);
  const file = readFileSync(join(root, 'fixtures/ledgers/mainnet-66192567.xdr.zst'));
  const o = { latest: 66192567, fetch: (async () => new Response(new Uint8Array(file))) as typeof fetch };
  expect(await observeCalls(db, 'mainnet', o)).toEqual({ from: 66192567, to: 66192567, calls: 1 });
  expect((await observeCalls(db, 'mainnet', o))!.calls).toBe(0);
  expect((await db.query('select verifier, calls from vkscope.observed_calls')).rows).toEqual([
    { verifier: usdc, calls: 1 },
  ]);
});
