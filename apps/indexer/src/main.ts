#!/usr/bin/env node
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { publicReport, type Report } from '@vkscope/core';
import { connect, importCensus, pruneLimits, type Db } from '@vkscope/db';
import { senderFromEnv } from '@vkscope/notify';
import {
  downloadArchive,
  NETWORKS,
  readArchiveState,
  runCensus,
  StellarRpc,
  type Census,
  type Network,
} from '@vkscope/stellar';
import { runAlerts, type AlertOptions } from './alerts.js';
import { observeCalls } from './calls.js';
import { pollContracts } from './poll.js';

const env = process.env;
const need = (name: string): string => {
  const v = env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
};
const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);
const NETWORK_LIST: Network[] = ['mainnet', 'testnet'];
const rpcFor = (n: Network) => new StellarRpc(env[`${n.toUpperCase()}_RPC_URL`] ?? NETWORKS[n].rpc);

const alertOptions = (): AlertOptions => {
  const allowLocalWebhooks = env['ALLOW_LOCAL_WEBHOOKS'] === '1';
  if (allowLocalWebhooks && env['NODE_ENV'] === 'production')
    throw new Error('ALLOW_LOCAL_WEBHOOKS cannot be used in production');
  return { site: need('SITE_URL').replace(/\/$/, ''), secret: need('APP_SECRET'), email: senderFromEnv(env), reviewEmail: env['REVIEW_EMAIL'] ?? null, allowLocalWebhooks }; // prettier-ignore
};

async function census(db: Db, network: Network): Promise<void> {
  const dir = join(env['ARCHIVE_DIR'] ?? '.cache/archive', network);
  mkdirSync(dir, { recursive: true });
  await downloadArchive(NETWORKS[network].archive, dir, { log });
  const c = await runCensus(network, NETWORKS[network].passphrase, dir, { log });
  const changes = await importCensus(db, c);
  log(
    `${network} census at ledger ${c.ledger}: ${c.rows.length} contracts, ${changes} changes, ${c.coverage.contractsFailed.length} failed`,
  );
  // Old buckets are no longer part of the state. Only files this program downloaded are removed.
  const current = new Set(readArchiveState(dir).buckets.map((b) => `${b.hash}.xdr.gz`));
  for (const f of readdirSync(dir)) if (/^[0-9a-f]{64}\.xdr\.gz$/.test(f) && !current.has(f)) rmSync(join(dir, f));
}

/** Repeats a task. A failure is logged and tried again at the next turn, and does not stop the others. */
function every(name: string, minutes: number, task: () => Promise<unknown>, health: Map<string, number>): void {
  const turn = async () => {
    try {
      const result = await task();
      health.set(name, Date.now());
      if (result) log(`${name}: ${JSON.stringify(result)}`);
    } catch (e) {
      log(`${name} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    setTimeout(() => void turn(), minutes * 60_000);
  };
  void turn();
}

async function run(db: Db): Promise<void> {
  const options = alertOptions();
  const started = Date.now();
  const health = new Map<string, number>();
  every('poll mainnet', 5, () => pollContracts(db, rpcFor('mainnet'), 'mainnet'), health);
  every('poll testnet', 60, () => pollContracts(db, rpcFor('testnet'), 'testnet'), health);
  every('alerts', 0.25, async () => (await runAlerts(db, options)) || null, health);
  every('calls', 10, async () => {
    // The lake is a few ledgers behind the network.
    const { latestLedger } = await rpcFor('mainnet').call<{ latestLedger: number }>('getHealth');
    return observeCalls(db, 'mainnet', { latest: latestLedger - 100 });
  }, health); // prettier-ignore
  every('prune', 60, async () => void (await pruneLimits(db)), health);
  const port = Number(env['PORT'] ?? 8000);
  createServer((_req, res) => {
    const last = Math.max(started, health.get('poll mainnet') ?? 0);
    res.writeHead(Date.now() - last < 30 * 60_000 ? 200 : 503).end();
  }).listen(port, () => log(`health check on port ${port}`));
}

async function reviews(db: Db, action?: string, network?: string, contract?: string): Promise<void> {
  if (action === 'clear') {
    const r = await db.query<{ report: Report; source: string }>(
      `update vkscope_private.reviews set state = 'cleared', cleared_at = now() where network = $1 and contract_id = $2 and state = 'pending' returning report, source`,
      [network, contract],
    );
    if (r.rowCount === 0) throw new Error('nothing is waiting for that contract');
    for (const { report, source } of r.rows) {
      if (source === 'rebuild') await db.query('update vkscope.submissions set withheld = false where network = $1 and contract_id = $2', [network, contract]);
      else await db.query('update vkscope.contracts set report = $3, under_review = false where network = $1 and id = $2', [network, contract, JSON.stringify(publicReport(report, true))]);
    } // prettier-ignore
    log(`${contract} is public now`);
    return;
  }
  const { rows } = await db.query(
    `select network, contract_id, source, created_at, report from vkscope_private.reviews where state = 'pending' order by created_at`,
  );
  console.log(JSON.stringify(rows, null, 2));
}

const HELP = `Usage: indexer <command>
  run                                  poll, observe calls and send alerts until stopped
  poll|census <network>                do one pass
  import <census.json[.gz]>            load a census file
  reviews [clear <network> <contract>] list private findings, or publish one after review`;

async function main(): Promise<void> {
  const [command, a, b, c] = process.argv.slice(2);
  const network = (): Network => {
    if (!NETWORK_LIST.includes(a as Network)) throw new Error('give a network: mainnet or testnet');
    return a as Network;
  };
  if (!command || command === 'help') return console.log(HELP);
  const db = connect(need('DATABASE_URL'));
  if (command === 'run') return run(db);
  try {
    if (command === 'poll') log(JSON.stringify(await pollContracts(db, rpcFor(network()), network())));
    else if (command === 'census') await census(db, network());
    else if (command === 'import') {
      const raw = readFileSync(a ?? '');
      const file = JSON.parse((a!.endsWith('.gz') ? gunzipSync(raw) : raw).toString()) as Census;
      log(`${await importCensus(db, file)} changes`);
    } else if (command === 'reviews') await reviews(db, a, b, c);
    else throw new Error(HELP);
  } finally {
    await db.end();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
