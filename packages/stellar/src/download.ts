import { createWriteStream, existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { readArchiveState } from './archive.js';

/**
 * Downloads the newest checkpoint of a history archive into `dir`. Files already there are kept.
 * Buckets are named by their hash, which the scanner checks while it reads them.
 */
export async function downloadArchive(
  base: string,
  dir: string,
  options: { log?: (line: string) => void; parallel?: number; refresh?: boolean } = {},
): Promise<void> {
  const { log = () => undefined, parallel = 4, refresh = true } = options;
  mkdirSync(dir, { recursive: true });
  const state = join(dir, 'has.json');
  if (refresh || !existsSync(state)) {
    const r = await fetch(`${base}/.well-known/stellar-history.json`, { signal: AbortSignal.timeout(30_000) });
    if (!r.ok) throw new Error(`history archive returned ${r.status}`);
    writeFileSync(state, await r.text());
  }
  const queue = readArchiveState(dir).buckets.filter((b) => !existsSync(join(dir, `${b.hash}.xdr.gz`)));
  log(`${queue.length} buckets to download`);
  await Promise.all(
    Array.from({ length: Math.min(parallel, queue.length) }, async () => {
      for (let b = queue.pop(); b; b = queue.pop()) {
        const { hash } = b;
        const file = join(dir, `${hash}.xdr.gz`);
        for (let attempt = 1; ; attempt++) {
          try {
            const url = `${base}/bucket/${hash.slice(0, 2)}/${hash.slice(2, 4)}/${hash.slice(4, 6)}/bucket-${hash}.xdr.gz`;
            const r = await fetch(url);
            if (!r.ok || !r.body) throw new Error(`bucket ${hash.slice(0, 8)} returned ${r.status}`);
            await pipeline(Readable.fromWeb(r.body), createWriteStream(`${file}.part`));
            renameSync(`${file}.part`, file);
            break;
          } catch (e) {
            if (attempt === 4) throw e;
            await new Promise((done) => setTimeout(done, 1000 * 2 ** attempt));
          }
        }
        log(`downloaded ${hash.slice(0, 8)}, ${queue.length} waiting`);
      }
    }),
  );
}
