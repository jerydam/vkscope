import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { runPool } from './pool.js';

export interface ArchiveState {
  currentLedger: number;
  networkPassphrase: string;
  /** Newest first. */
  buckets: { hash: string; hot: boolean }[];
}

export interface ScanJob {
  order: number;
  path: string;
  hash: string;
  hot: boolean;
  codeDir?: string;
  instances?: boolean;
  /** Hex contract IDs whose other entries to return. */
  contracts?: string[];
  /** Hex SHA-256 of the ledger keys whose expiry to return. */
  ttlKeys?: string[];
}
export interface BucketResult {
  /** hash, last modified ledger, removed */
  code: [string, number, boolean][];
  /** contract ID, base64 ScVal (empty when removed), last modified ledger */
  instances: [string, string, number][];
  /** CAP-85 code tags: hex of owner contract and tag, base64 ScVal of the code hash (empty when removed) */
  tags: [string, string][];
  /** entry ID, base64 ContractDataEntry after its ext. Only entries that may hold a point or a contract address. */
  data: [string, string][];
  /** 32-byte IDs of every other data record seen, including removals. */
  others: Uint8Array;
  ttl: [string, number][];
  records: number;
}

interface HistoryArchiveState {
  currentLedger: number;
  networkPassphrase: string;
  currentBuckets: { curr: string; snap: string }[];
  hotArchiveBuckets?: { curr: string; snap: string }[];
}

export function readArchiveState(dir: string): ArchiveState {
  const has = JSON.parse(readFileSync(join(dir, 'has.json'), 'utf8')) as HistoryArchiveState;
  const list = (levels: { curr: string; snap: string }[] | undefined, hot: boolean) =>
    (levels ?? [])
      .flatMap((l) => [l.curr, l.snap])
      .filter((h) => {
        if (!/^[0-9a-f]{64}$/.test(h)) throw new Error('invalid bucket hash');
        return !/^0+$/.test(h);
      })
      .map((hash) => ({ hash, hot }));
  return {
    currentLedger: has.currentLedger,
    networkPassphrase: has.networkPassphrase,
    buckets: [...list(has.currentBuckets, false), ...list(has.hotArchiveBuckets, true)],
  };
}

/** Scans every bucket with a pool of workers. Results come back in bucket order, newest first. */
export async function scanArchive(
  dir: string,
  want: Omit<ScanJob, 'order' | 'path' | 'hash' | 'hot'>,
  workers = 6,
): Promise<{ state: ArchiveState; live: BucketResult[]; hot: BucketResult[] }> {
  const state = readArchiveState(dir);
  if (want.codeDir) mkdirSync(want.codeDir, { recursive: true });
  const jobs: ScanJob[] = state.buckets.map((b, order) => ({
    ...want,
    order,
    path: join(dir, `${b.hash}.xdr.gz`),
    hash: b.hash,
    hot: b.hot,
  }));
  for (const j of jobs) if (!existsSync(j.path)) throw new Error(`missing bucket ${j.hash}`);
  // Largest first, so one big bucket does not run alone at the end.
  const sorted = jobs.toSorted((a, b) => statSync(b.path).size - statSync(a.path).size);
  const done = await runPool<ScanJob, BucketResult>(new URL('./archive-worker.js', import.meta.url), sorted, workers);
  const results = new Array<BucketResult>(jobs.length);
  sorted.forEach((j, i) => (results[j.order] = done[i]!));
  return {
    state,
    live: results.filter((_, i) => !state.buckets[i]!.hot),
    hot: results.filter((_, i) => state.buckets[i]!.hot),
  };
}

/** Keeps the newest record of each key. The live list wins over the hot archive. */
export function newest<T>(
  live: Iterable<T>[],
  hot: Iterable<T>[],
  key: (t: T) => string,
  removed: (t: T) => boolean,
): Map<string, { value: T; evicted: boolean }> {
  const out = new Map<string, { value: T; evicted: boolean }>();
  const seenLive = new Set<string>();
  for (const [lists, evicted] of [
    [live, false],
    [hot, true],
  ] as const) {
    const seen = new Set<string>();
    for (const list of lists) {
      for (const t of list) {
        const k = key(t);
        if (seen.has(k) || (evicted && out.has(k))) continue;
        seen.add(k);
        if (!evicted) seenLive.add(k);
        if (!removed(t)) out.set(k, { value: t, evicted });
      }
    }
  }
  return out;
}

/** Newest version of each data entry, or nothing when it was later removed or replaced by an irrelevant value. */
export function newestData(live: BucketResult[], hot: BucketResult[]): string[] {
  const wanted = new Set([...live, ...hot].flatMap((b) => b.data.map((d) => d[0])));
  const out = new Map<string, string>();
  for (const buckets of [live, hot]) {
    // An evicted entry is removed from the live list, so a removal there does not hide the hot archive.
    const seen = new Set<string>(out.keys());
    for (const b of buckets) {
      const here = new Set<string>();
      const bytes = Buffer.from(b.others.buffer, b.others.byteOffset, b.others.byteLength);
      for (let i = 0; i < bytes.length; i += 32) {
        const id = bytes.toString('hex', i, i + 32);
        if (wanted.has(id)) here.add(id);
      }
      for (const [id, entry] of b.data) {
        if (!seen.has(id)) out.set(id, entry);
        here.add(id);
      }
      for (const id of here) seen.add(id);
    }
  }
  return [...out.values()];
}
