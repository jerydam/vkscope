import { Worker } from 'node:worker_threads';

type Reply<R> = { result: R } | { error: string };

/** Runs jobs on worker threads. Results are in job order; jobs start from the first. */
export async function runPool<J, R>(script: URL, jobs: readonly J[], size: number): Promise<R[]> {
  const results = new Array<R>(jobs.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, jobs.length) }, async () => {
      const worker = new Worker(script);
      try {
        while (next < jobs.length) {
          const index = next++;
          results[index] = await new Promise<R>((resolve, reject) => {
            const done = (m: Reply<R>) => {
              worker.off('error', reject);
              if ('error' in m) reject(new Error(m.error));
              else resolve(m.result);
            };
            worker.once('message', done);
            worker.once('error', reject);
            worker.postMessage(jobs[index]);
          });
        }
      } finally {
        await worker.terminate();
      }
    }),
  );
  return results;
}
