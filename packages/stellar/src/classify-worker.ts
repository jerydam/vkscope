import { parentPort } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import { analyseWasm, WasmError } from '@vkscope/core';

/** Returns the hashes worth a closer look: anything that is not plainly unrelated. */
parentPort!.on('message', (job: { dir: string; hashes: string[] }) => {
  try {
    const kinds: [string, string][] = [];
    const failed: [string, string][] = [];
    for (const h of job.hashes) {
      try {
        const { kind } = analyseWasm(new Uint8Array(readFileSync(`${job.dir}/${h}.wasm`))).classification;
        if (kind !== 'none') kinds.push([h, kind]);
      } catch (e) {
        if (!(e instanceof WasmError)) throw e;
        failed.push([h, e.message]);
      }
    }
    parentPort!.postMessage({ result: { kinds, failed } });
  } catch (e) {
    parentPort!.postMessage({ error: String(e) });
  }
});
