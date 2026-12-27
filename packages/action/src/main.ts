import { appendFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { applyRebuild, parseManifest } from '@vkscope/core';
import { checkSandbox, rebuild, toolsDir } from '@vkscope/rebuild';
import { inspectContract, NETWORKS, StellarRpc } from '@vkscope/stellar';
import { againstCommitted, againstDeployed, exitCode, TITLES } from './decide.js';

const env = process.env;
/** Text in workflow commands must not start a new one. */
const oneLine = (s: string) => s.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
const write = (file: string | undefined, text: string) => file && appendFileSync(file, text);

async function main(): Promise<number> {
  const workspace = resolve(env['GITHUB_WORKSPACE'] ?? '.');
  const file = resolve(workspace, env['INPUT_MANIFEST'] || 'vkscope.json');
  const compare = env['INPUT_COMPARE'] || 'deployed';
  if (compare !== 'deployed' && compare !== 'committed') throw new Error('compare must be deployed or committed');
  const parsed = parseManifest(JSON.parse(readFileSync(file, 'utf8')));
  if (!parsed.ok) throw new Error(`the manifest is not valid: ${parsed.errors.join('; ')}`);
  const tools = toolsDir();
  const problem = await checkSandbox(tools);
  if (problem) throw new Error(`the build sandbox does not work on this runner: ${problem}`);
  const m = parsed.manifest;
  const result = await rebuild(m, { tools, source: workspace, onStep: (s) => console.log(s) });
  for (const s of result.steps) {
    // The log comes from the code under test, so commands inside it are switched off while it is shown.
    const stop = `vkscope-${crypto.randomUUID()}`;
    console.log(
      `::group::${oneLine(s.name)}\n::stop-commands::${stop}\n$ ${s.command}\n${s.log}\n::${stop}::\n::endgroup::`,
    );
  }
  const decision =
    compare === 'committed'
      ? againstCommitted(result)
      : againstDeployed(
          applyRebuild(await inspectContract(new StellarRpc(NETWORKS[m.network].rpc), m.network, m.contract), result),
        );
  const code = exitCode(decision.outcome, env['INPUT_ALLOW_UNKNOWN'] === 'true');
  const title = TITLES[decision.outcome];
  write(env['GITHUB_OUTPUT'], `result=${decision.outcome}\nkey-hash=${result.keyHash ?? ''}\n`);
  write(
    env['GITHUB_STEP_SUMMARY'],
    `### ${title}\n\n${decision.reason}\n\n\`${m.contract}\` on ${m.network}\n\nA matching key does not mean the circuit is free of bugs.\n`,
  );
  console.log(`::${code ? 'error' : 'notice'} title=${oneLine(title)}::${oneLine(decision.reason)}`);
  return code;
}

main().then(
  (code) => (process.exitCode = code),
  (e: unknown) => {
    console.log(`::error title=vkscope failed::${oneLine(e instanceof Error ? e.message : String(e))}`);
    process.exitCode = 2;
  },
);
