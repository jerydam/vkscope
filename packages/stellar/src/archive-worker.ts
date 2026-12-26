import { parentPort } from 'node:worker_threads';
import { createHash } from 'node:crypto';
import { existsSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  bucketRecords,
  ENTRY,
  mayMatter,
  readPrefix,
  SCV_EXECUTABLE_TAG,
  SCV_INSTANCE,
  skipScVal,
} from './bucket-scan.js';
import type { BucketResult, ScanJob } from './archive.js';

/** ScAddress type of a contract, and the durability value of persistent entries. */
const CONTRACT = 1;

/** End of a live entry's body. The LedgerEntry `ext` follows it, and is void because Soroban entries have no sponsor. */
function bodyEnd(rec: Buffer): number {
  const end = rec.length - 4;
  if (rec.readUInt32BE(end) !== 0) throw new Error('unexpected ledger entry extension');
  return end;
}

async function scan(job: ScanJob): Promise<BucketResult> {
  const out: BucketResult = {
    code: [],
    instances: [],
    tags: [],
    data: [],
    others: new Uint8Array(),
    ttl: [],
    records: 0,
  };
  const others: Buffer[] = [];
  const contracts = job.contracts && new Set(job.contracts);
  const ttlKeys = job.ttlKeys && new Set(job.ttlKeys);
  for await (const batch of bucketRecords(job.path, job.hash)) {
    out.records += batch.length;
    for (const rec of batch) {
      const p = readPrefix(rec, job.hot);
      if (!p) continue;
      if (p.type === ENTRY.contractCode && job.codeDir) {
        if (p.dead) {
          out.code.push([rec.toString('hex', p.body, p.body + 32), 0, true]);
          continue;
        }
        // ext: void, or v1 (an ext, then cost inputs: another ext and 10 u32 counters).
        const at = p.body + (rec.readUInt32BE(p.body) === 0 ? 4 : 52);
        const hash = rec.toString('hex', at, at + 32);
        const length = rec.readUInt32BE(at + 32);
        const code = rec.subarray(at + 36, at + 36 + length);
        if (createHash('sha256').update(code).digest('hex') !== hash) throw new Error(`code hash mismatch ${hash}`);
        const file = join(job.codeDir, `${hash}.wasm`);
        if (!existsSync(file)) {
          const tmp = `${file}.${process.pid}.${job.order}`;
          writeFileSync(tmp, code);
          renameSync(tmp, file);
        }
        out.code.push([hash, p.lastModified, false]);
      } else if (p.type === ENTRY.contractData) {
        const at = p.body + (p.dead ? 0 : 4);
        if (rec.readUInt32BE(at) !== CONTRACT) continue;
        const instance = rec.readUInt32BE(at + 36) === SCV_INSTANCE;
        if (instance && job.instances) {
          const id = rec.toString('hex', at + 4, at + 36);
          // After the key come 4 bytes of durability, then the value.
          out.instances.push([id, p.dead ? '' : rec.toString('base64', at + 44, bodyEnd(rec)), p.lastModified]);
        } else if (job.instances && rec.readUInt32BE(at + 36) === SCV_EXECUTABLE_TAG) {
          const keyEnd = skipScVal(rec, at + 36);
          // Owner contract and tag, then 4 bytes of durability, then the code hash as an ScVal.
          const id = rec.toString('hex', at + 4, keyEnd);
          out.tags.push([id, p.dead ? '' : rec.toString('base64', keyEnd + 4, bodyEnd(rec))]);
        } else if (!instance && contracts?.has(rec.toString('hex', at + 4, at + 36))) {
          const end = p.dead ? rec.length : bodyEnd(rec);
          const keyEnd = skipScVal(rec, at + 36);
          // Contract, key and durability identify the entry.
          const id = createHash('sha256')
            .update(keyEnd < 0 ? rec.subarray(at, end) : rec.subarray(at, keyEnd + 4))
            .digest();
          if (!p.dead && (keyEnd < 0 || mayMatter(rec, keyEnd + 4, end))) {
            out.data.push([id.toString('hex'), rec.toString('base64', at, end)]);
          } else others.push(id);
        }
      } else if (p.type === ENTRY.ttl && ttlKeys && !p.dead) {
        const key = rec.toString('hex', p.body, p.body + 32);
        if (ttlKeys.has(key)) out.ttl.push([key, rec.readUInt32BE(p.body + 32)]);
      }
    }
  }
  out.others = Uint8Array.from(Buffer.concat(others));
  return out;
}

parentPort!.on('message', (job: ScanJob) => {
  scan(job).then(
    (result) => parentPort!.postMessage({ result }),
    (e: unknown) => parentPort!.postMessage({ error: String(e) }),
  );
});
