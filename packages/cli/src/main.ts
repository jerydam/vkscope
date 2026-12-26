#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  exitCode,
  KNOWN_SETUPS,
  readPtau,
  toHex,
  toMarkdown,
  toText,
  TOOL_NAME,
  TOOL_VERSION,
  type Report,
} from '@vkscope/core';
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
  ${TOOL_NAME} census --network mainnet|testnet --out <dir> [--archive <dir>] [--offline]
  ${TOOL_NAME} ptau <file>

Options
  --network   mainnet (default) or testnet
  --rpc       RPC URL to use instead of the default
  --format    text (default), json or markdown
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

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      network: { type: 'string', default: 'mainnet' },
      rpc: { type: 'string' },
      format: { type: 'string', default: 'text' },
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
    console.error(`${TOOL_NAME}: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 2;
  },
);
