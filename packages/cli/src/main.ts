#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  applyRebuild,
  exitCode,
  KNOWN_SETUPS,
  type Manifest,
  parseManifest,
  readPtau,
  type Report,
  toHex,
  toMarkdown,
  TOOL_NAME,
  TOOL_VERSION,
  toText,
} from '@vkscope/core';
import { checkSandbox, rebuild, toolsDir } from '@vkscope/rebuild';
import {
  downloadArchive,
  inspectContract,
  NETWORKS,
  runCensus,
  splitCensus,
  StellarRpc,
  type Network,
} from '@vkscope/stellar';

const HELP = `${TOOL_NAME} ${TOOL_VERSION}
Shows what can be proven about a ZK verifier on Stellar.

  ${TOOL_NAME} inspect <contract-id> [--network mainnet|testnet] [--format text|json|markdown]
  ${TOOL_NAME} verify <contract-id> --manifest vkscope.json [--source <dir>] [--format text|json|markdown]
  ${TOOL_NAME} init [contract-id] [--network mainnet|testnet] [--system groth16|ultrahonk|risc0]
  ${TOOL_NAME} validate [vkscope.json]
  ${TOOL_NAME} census --network mainnet|testnet --out <dir> [--archive <dir>] [--offline]
  ${TOOL_NAME} ptau <file>

Options
  --network   mainnet (default) or testnet
  --rpc       RPC URL to use instead of the default
  --format    text (default), json or markdown
  --manifest  manifest file (default vkscope.json)
  --source    build this folder instead of downloading the commit in the manifest
  --system    proof system for init (default groth16)
  --out       where census writes its results
  --archive   where census keeps ledger files, several GB (default .cache/archive/<network>)
  --offline   use the ledger files already there
  --private   where census writes critical mainnet findings (default private)

Exit codes: 0 checks passed, 1 a proven failure, 2 the tool failed, 3 inconclusive
`;

function print(r: Report, format: string): void {
  process.stdout.write(
    format === 'json' ? JSON.stringify(r, null, 2) + '\n' : format === 'markdown' ? toMarkdown(r) : toText(r),
  );
}

class InvalidManifest extends Error {}

function readManifest(file: string): Manifest {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`could not read ${file}: ${(e as Error).message}`, { cause: e });
  }
  const r = parseManifest(value);
  if (!r.ok) throw new InvalidManifest(`${file} is not valid\n  ${r.errors.join('\n  ')}`);
  return r.manifest;
}

function template(contract = '', network: Network, system: string): Record<string, unknown> {
  const compiler = {
    groth16: { name: 'circom', version: '2.2.3' },
    ultrahonk: { name: 'nargo', version: '1.1.0', backend: '6.1.0' },
    risc0: { name: 'risc0', version: '' },
  }[system];
  if (!compiler) throw new Error(`unknown system ${system}`);
  const file = { url: '', sha256: '' };
  return {
    version: 1,
    contract,
    network,
    repository: '',
    commit: '',
    system,
    curve: 'bn254',
    circuit: '',
    compiler,
    ...(system === 'groth16' ? { provingKey: file, ptau: file } : {}),
    ...(system === 'risc0' ? { imageId: '' } : {}),
  };
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      network: { type: 'string', default: 'mainnet' },
      rpc: { type: 'string' },
      format: { type: 'string', default: 'text' },
      manifest: { type: 'string', default: 'vkscope.json' },
      source: { type: 'string' },
      system: { type: 'string', default: 'groth16' },
      out: { type: 'string' },
      archive: { type: 'string' },
      offline: { type: 'boolean' },
      private: { type: 'string', default: 'private' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean' },
    },
  });
  if (values.version) return (console.log(TOOL_VERSION), 0);
  const [command, target] = positionals;
  if (values.help || !command) return (process.stdout.write(HELP), command || values.help ? 0 : 2);
  if (!['text', 'json', 'markdown'].includes(values.format)) throw new Error(`unknown format ${values.format}`);
  if (!Object.hasOwn(NETWORKS, values.network)) throw new Error(`unknown network ${values.network}`);
  const network = values.network as Network;
  switch (command) {
    case 'inspect': {
      if (!target) throw new Error('inspect needs a contract ID');
      const r = await inspectContract(new StellarRpc(values.rpc ?? NETWORKS[network].rpc), network, target);
      print(r, values.format);
      return exitCode(r);
    }
    case 'verify': {
      const manifest = readManifest(values.manifest);
      if (!target) throw new Error('verify needs a contract ID');
      if (target !== manifest.contract) throw new Error(`the manifest is for ${manifest.contract}`);
      const tools = toolsDir();
      const problem = await checkSandbox(tools);
      if (problem) throw new Error(`the build sandbox does not work here: ${problem}. See docs/SETUP.md`);
      const rpc = new StellarRpc(values.rpc ?? NETWORKS[manifest.network].rpc);
      const report = await inspectContract(rpc, manifest.network, target);
      const result = await rebuild(manifest, {
        tools,
        onStep: (name) => console.error(name),
        ...(values.source === undefined ? {} : { source: values.source }),
      });
      if (result.problem) for (const s of result.steps) console.error(`\n$ ${s.command}\n${s.log}`);
      const r = applyRebuild(report, result);
      print(r, values.format);
      return exitCode(r);
    }
    case 'init': {
      if (existsSync(values.manifest)) throw new Error(`${values.manifest} already exists`);
      writeFileSync(values.manifest, JSON.stringify(template(target, network, values.system), null, 2) + '\n');
      console.log(`Wrote ${values.manifest}. Fill in the empty fields, then run ${TOOL_NAME} validate.`);
      return 0;
    }
    case 'validate': {
      const m = readManifest(target ?? values.manifest);
      console.log(`Valid manifest for ${m.contract} on ${m.network}`);
      if (m.system === 'groth16' && !(m.provingKey && m.ptau)) {
        console.log('Without provingKey and ptau, the match will be reported as unknown.');
      }
      return 0;
    }
    case 'census': {
      if (!values.out) throw new Error('census needs --out');
      const log = (line: string) => console.error(line);
      const dir = values.archive ?? join('.cache/archive', network);
      if (!values.offline) await downloadArchive(NETWORKS[network].archive, dir, { log });
      const census = await runCensus(network, NETWORKS[network].passphrase, dir, { log });
      const { open, review } = splitCensus(census);
      mkdirSync(values.out, { recursive: true });
      writeFileSync(join(values.out, `census-${network}.json`), JSON.stringify(open, null, 1) + '\n');
      if (review.length > 0) {
        mkdirSync(values.private, { recursive: true, mode: 0o700 });
        const file = join(values.private, `review-${network}-${census.ledger}.json`);
        writeFileSync(file, JSON.stringify(review, null, 1) + '\n', { mode: 0o600 });
        log(`${review.length} contracts need private review. Do not publish ${file}`);
      }
      return 0;
    }
    case 'ptau': {
      if (!target) throw new Error('ptau needs a file');
      const p = readPtau(readFileSync(target));
      const alpha = toHex(p.alpha);
      const beta = toHex(p.beta);
      const known = KNOWN_SETUPS.find((k) => k.alpha === alpha && k.beta === beta);
      console.log(`curve ${p.curve}\npower ${p.power}\ncontributions ${p.contributions}\nalpha ${alpha}\nbeta ${beta}`);
      console.log(known ? `matches ${known.name}` : 'matches no ceremony we know');
      return 0;
    }
    default:
      throw new Error(`unknown command ${command}`);
  }
}

main(process.argv.slice(2)).then(
  (code) => (process.exitCode = code),
  (e: unknown) => {
    if (e instanceof InvalidManifest) {
      console.error(e.message);
      process.exitCode = 1;
      return;
    }
    console.error(`${TOOL_NAME}: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 2;
  },
);
