import 'server-only';
import type { Queryable } from '@vkscope/db';
import type { Filters } from './filters';
import { ZK_KINDS } from './text';

export * from './filters';

export interface ContractRow {
  network: string;
  id: string;
  kind: string;
  confidence: string;
  archival: 'live' | 'archived';
  wasmHash: string;
  curves: string[] | null;
  keyCount: number;
  sourceRepo: string | null;
  underReview: boolean;
  lastModifiedLedger: number;
  checkedLedger: number;
  checkedAt: Date;
}

/** Newest first. The cursor is the last row's ledger and ID, so pages stay stable while data is added. */
export async function listContracts(q: Queryable, f: Filters, cursor: string | null, limit: number) {
  const args: unknown[] = [f.network];
  const arg = (v: unknown) => `$${args.push(v)}`;
  const where = ['c.network = $1'];
  if (f.kind === 'zk') where.push(`c.kind = any(${arg(ZK_KINDS)})`);
  else if (f.kind !== 'all') where.push(`c.kind = ${arg(f.kind)}`);
  if (f.archival !== 'all') where.push(`c.archival = ${arg(f.archival)}`);
  if (f.curve) where.push(`c.report -> 'classification' -> 'curves' ? ${arg(f.curve)}`);
  const hasKey = 'exists (select 1 from vkscope.contract_keys k where k.network = c.network and k.contract_id = c.id)';
  if (f.key) where.push(f.key === 'yes' ? hasKey : `not ${hasKey}`);
  if (f.q) {
    const like = arg(`%${f.q.replace(/[\\%_]/g, '\\$&')}%`);
    where.push(`(c.source_repo ilike ${like} or c.id ilike ${like} or exists (select 1 from vkscope.submissions s
      where s.network = c.network and s.contract_id = c.id and s.status = 'done' and not s.withheld and s.manifest ->> 'repository' ilike ${like}))`);
  }
  const count = await q.query<{ n: number }>(
    `select count(*) n from vkscope.contracts c where ${where.join(' and ')}`,
    args,
  );
  const at = /^(\d{1,15})\.(C[A-Z2-7]{55})$/.exec(cursor ?? '');
  if (at) where.push(`(c.last_modified_ledger, c.id) < (${arg(Number(at[1]))}, ${arg(at[2])})`);
  const { rows } = await q.query<ContractRow>(
    `select c.network, c.id, c.kind, c.confidence, c.archival, c.wasm_hash "wasmHash", c.report -> 'classification' -> 'curves' curves,
        (select count(distinct key_hash)::int from vkscope.contract_keys k where k.network = c.network and k.contract_id = c.id) "keyCount",
        c.source_repo "sourceRepo", c.under_review "underReview", c.last_modified_ledger "lastModifiedLedger",
        c.checked_ledger "checkedLedger", c.checked_at "checkedAt"
      from vkscope.contracts c where ${where.join(' and ')} order by c.last_modified_ledger desc, c.id desc limit ${arg(limit + 1)}`,
    args,
  );
  const more = rows.length > limit;
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return { total: count.rows[0]!.n, rows: page, next: more && last ? `${last.lastModifiedLedger}.${last.id}` : null };
}

export interface NetworkStats {
  network: string;
  live: number;
  liveWithKey: number;
  archived: number;
  ledger: number | null;
  finishedAt: Date | null;
  coverage: { contracts: number; wasmHashes: number; wasmUnreadable: unknown[]; contractsFailed: unknown[] } | null;
  kinds: { kind: string; archival: string; n: number }[];
}
export async function stats(q: Queryable): Promise<NetworkStats[]> {
  const kinds = await q.query<{ network: string; kind: string; archival: string; n: number; keyed: number }>(
    `select network, kind, archival, count(*) n, count(*) filter (where exists
        (select 1 from vkscope.contract_keys k where k.network = c.network and k.contract_id = c.id)) keyed
      from vkscope.contracts c group by 1, 2, 3 order by 4 desc`,
  );
  const runs = await q.query<{
    network: string;
    ledger: number;
    finished_at: Date;
    coverage: NetworkStats['coverage'];
  }>('select distinct on (network) * from vkscope.census_runs order by network, ledger desc');
  return ['mainnet', 'testnet'].map((network) => {
    const rows = kinds.rows.filter((r) => r.network === network);
    const zk = (state: string) => rows.filter((r) => ZK_KINDS.includes(r.kind) && r.archival === state);
    const sum = (list: typeof rows, f: 'n' | 'keyed') => list.reduce((n, r) => n + r[f], 0);
    const run = runs.rows.find((r) => r.network === network);
    return {
      network,
      live: sum(zk('live'), 'n'),
      liveWithKey: sum(zk('live'), 'keyed'),
      archived: sum(zk('archived'), 'n'),
      ledger: run?.ledger ?? null,
      finishedAt: run?.finished_at ?? null,
      coverage: run?.coverage ?? null,
      kinds: rows.map(({ kind, archival, n }) => ({ kind, archival, n })),
    };
  });
}

export const contractsWithKey = async (q: Queryable, hash: string) =>
  (
    await q.query<{ network: string; id: string; kind: string; archival: string; path: string; system: string; curve: string; publicInputs: number | null; ledger: number }>(
      `select c.network, c.id, c.kind, c.archival, k.path, k.system, k.curve, k.public_inputs "publicInputs", c.last_modified_ledger ledger
        from vkscope.contract_keys k join vkscope.contracts c on c.network = k.network and c.id = k.contract_id
        where k.key_hash = $1 order by c.network, c.last_modified_ledger desc limit 200`,
      [hash],
    )
  ).rows; // prettier-ignore

export interface CallRow {
  entry: string;
  verifier: string;
  calls: number;
  firstLedger: number;
  lastLedger: number;
  lastTransaction: string;
  keyHashes: string[];
}
export async function callsFor(q: Queryable, network: string, id: string) {
  const { rows } = await q.query<CallRow>(
    `select entry, verifier, calls, first_ledger "firstLedger", last_ledger "lastLedger", last_transaction "lastTransaction", key_hashes "keyHashes"
      from vkscope.observed_calls where network = $1 and (verifier = $2 or entry = $2) order by last_ledger desc limit 50`,
    [network, id],
  );
  const links = await q.query<{ stored_links: string[] }>(
    'select stored_links from vkscope.contracts where network = $1 and id = $2',
    [network, id],
  );
  return { observed: rows, inferred: links.rows[0]?.stored_links ?? [] };
}

export interface SubmissionRow {
  id: string;
  network: string;
  contractId: string;
  manifest: { repository: string; commit: string; circuit: string; system: string };
  status: 'queued' | 'running' | 'done' | 'failed';
  step: string | null;
  withheld: boolean;
  createdAt: Date;
  finishedAt: Date | null;
}
export const SUBMISSION = `id, network, contract_id "contractId", manifest, status, step, withheld, created_at "createdAt", finished_at "finishedAt"`;
export const submissionsFor = async (q: Queryable, network: string, id: string) =>
  (await q.query<SubmissionRow>(`select ${SUBMISSION} from vkscope.submissions where network = $1 and contract_id = $2 order by created_at desc limit 10`, [network, id])).rows; // prettier-ignore
