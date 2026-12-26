#!/usr/bin/env node
import { connect } from '@vkscope/db';
import { checkSandbox, toolsDir } from '@vkscope/rebuild';
import { runOne } from './work.js';

/**
 * Waits for one job, runs it and exits, so the platform starts a fresh container for the next one.
 * With --loop it keeps going, for local development.
 */
async function main(): Promise<void> {
  const url = process.env['DATABASE_URL'];
  if (!url) throw new Error('DATABASE_URL is not set');
  // Sandboxed tools get an empty environment. Removing it here as well protects against mistakes in our code.
  delete process.env['DATABASE_URL'];
  const tools = toolsDir();
  const problem = await checkSandbox(tools);
  if (problem) throw new Error(`refusing to run untrusted builds: ${problem}`);
  const db = connect(url, 2);
  const loop = process.argv.includes('--loop');
  console.log('sandbox checked, waiting for a job');
  let stop = false;
  for (const s of ['SIGTERM', 'SIGINT'] as const) process.on(s, () => (stop = true));
  while (!stop) {
    if (await runOne(db, { tools })) {
      console.log('job finished');
      if (!loop) break;
    } else await new Promise((r) => setTimeout(r, 2000));
  }
  await db.end();
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
