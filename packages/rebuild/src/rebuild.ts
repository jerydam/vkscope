import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import {
  BinFileError,
  keyHash,
  PTAU_FILES,
  parseUltraHonk,
  readR1cs,
  readZkey,
  sameSetup,
  type Manifest,
  type RebuildResult,
} from '@vkscope/core';
import { download, downloadChecked, DownloadError } from './fetch.js';
import { runSandboxed, type Limits } from './sandbox.js';
import { checkFile, CRS, hashFile, LIBRARIES, SNARKJS, tool, toolsDir, UnsupportedError } from './toolchains.js';

export interface RebuildOptions {
  /** Use this folder instead of downloading the commit. */
  source?: string;
  /** Use local setup files, by manifest field. Their hashes are still checked. */
  files?: { provingKey?: string; ptau?: string };
  tools?: string;
  limits?: Partial<Limits>;
  onStep?: (name: string) => void;
}

const MB = 1024 * 1024;
const MAX = { source: 100 * MB, provingKey: 2048 * MB, ptau: 4096 * MB };
const run = promisify(execFile);

class Unknown extends Error {}

/** Unpacks the source inside the sandbox, then runs the arguments in it. No script from the repository is run. */
const UNPACK =
  'mkdir -p src && tar -xzf /in/source.tgz -C src --strip-components=1 --no-same-owner --no-same-permissions && cd src && exec "$@"';

/** Rebuilds a key from published files. Downloads first, then runs each tool without a network. */
export async function rebuild(manifest: Manifest, options: RebuildOptions = {}): Promise<RebuildResult> {
  const tools = resolve(options.tools ?? toolsDir());
  const step = options.onStep ?? (() => undefined);
  const dir = await mkdtemp(join(tmpdir(), 'rebuild-'));
  const result: RebuildResult = {
    manifest,
    keyHash: null,
    problem: null,
    contributions: null,
    ptauName: null,
    fromRepository: options.source === undefined,
    versions: {},
    steps: [],
  };
  const sandboxed = async (name: string, command: string[], read: Record<string, string>, env = {}) => {
    step(name);
    const out = await mkdtemp(join(dir, 'out-'));
    const r = await runSandboxed({
      command,
      read,
      out,
      env,
      tools,
      ...(options.limits ? { limits: options.limits } : {}),
    });
    const shown = command[0] === 'sh' ? command.slice(4) : command;
    result.steps.push({ name, command: shown.join(' '), code: r.code, log: r.log });
    if (r.timedOut) throw new Unknown(`${name} took too long and was stopped.`);
    return { ...r, out };
  };

  try {
    if (manifest.system === 'risc0') throw new Unknown('RISC Zero guest programs are not rebuilt.');

    const archive = join(dir, 'source.tgz');
    if (options.source !== undefined) {
      await run('tar', ['--exclude=.git', '--exclude=node_modules', '-czf', archive, '-C', resolve(options.source), '--transform=s,^\\.,source,', '.']); // prettier-ignore
    } else {
      step('Download source');
      const repo = new URL(manifest.repository).pathname;
      const hash = await download(`https://codeload.github.com${repo}/tar.gz/${manifest.commit}`, archive, MAX.source);
      result.versions['source archive'] = hash.slice(0, 16);
    }

    if (manifest.system === 'ultrahonk') {
      const { version, backend } = manifest.compiler;
      const nargo = await tool(tools, 'nargo', version);
      const bb = await tool(tools, 'bb', backend ?? '');
      await checkFile(tools, CRS);
      Object.assign(result.versions, { nargo: version, bb: backend });
      const read = { [archive]: '/in/source.tgz' };
      const copy = 'cd "$1" && "$2" compile && set -- target/*.json && test $# = 1 && cp "$1" /out/program.json';
      const compiled = await sandboxed(
        'Compile circuit',
        ['sh', '-c', UNPACK, 'sh', 'sh', '-c', copy, 'sh', manifest.circuit, nargo],
        read,
      );
      if (compiled.code !== 0) throw new Unknown('The circuit did not compile. The log has the reason.');
      const made = await sandboxed(
        'Derive key',
        [bb, 'write_vk', '-t', 'evm', '-b', '/in/program.json', '-o', '/out'],
        { [join(compiled.out, 'program.json')]: '/in/program.json' },
        { HOME: '/work', CRS_PATH: '/tools/crs/.bb-crs' },
      );
      if (made.code !== 0)
        throw new Unknown('bb could not derive a key. The circuit may be too large for this service.');
      const key = parseUltraHonk(new Uint8Array(await readFile(join(made.out, 'vk'))));
      if (!key) throw new Unknown('bb wrote a key in a format we do not read.');
      result.keyHash = keyHash(key);
      return result;
    }

    const { version, optimization } = manifest.compiler;
    const circom = await tool(tools, 'circom', version);
    const snarkjs = await tool(tools, 'snarkjs', SNARKJS);
    Object.assign(result.versions, { circom: version, snarkjs: SNARKJS });
    if (!manifest.circuit.endsWith('.circom')) throw new Unknown('The circuit path must end in .circom.');
    const read: Record<string, string> = { [archive]: '/in/source.tgz' };
    for (const l of manifest.libraries ?? []) {
      const at = LIBRARIES[`${l.name}@${l.version}`];
      if (!at)
        throw new UnsupportedError(
          `${l.name} ${l.version} is not in our list. We have ${Object.keys(LIBRARIES).join(', ')}`,
        );
      read[join(tools, at)] = `/work/src/node_modules/${l.name}`;
      result.versions[l.name] = l.version;
    }
    const compiled = await sandboxed(
      'Compile circuit',
      ['sh', '-c', UNPACK, 'sh', circom, manifest.circuit, '--r1cs', '-p', manifest.curve === 'bn254' ? 'bn128' : 'bls12381',
        ...(optimization ? [`--${optimization}`] : []), '-l', 'node_modules', '-o', '/out'], // prettier-ignore
      read,
    );
    const r1cs = join(
      compiled.out,
      manifest.circuit
        .split('/')
        .at(-1)!
        .replace(/\.circom$/, '.r1cs'),
    );
    if (compiled.code !== 0) throw new Unknown('The circuit did not compile. The log has the reason.');
    const facts = readR1cs(new Uint8Array(await readFile(r1cs)));
    result.versions['constraints'] = String(facts.constraints);

    if (!manifest.provingKey)
      throw new Unknown('No proving key (`.zkey`) was published. Without it the key cannot be tied to the circuit.');
    if (!manifest.ptau) throw new Unknown('No `.ptau` file was published, so the proving key cannot be checked.');
    const get = async (field: 'provingKey' | 'ptau'): Promise<string> => {
      const ref = manifest[field]!;
      const file = join(dir, field);
      const local = options.files?.[field];
      if (!local) {
        step(`Download ${field === 'ptau' ? '.ptau' : 'proving key'}`);
        await downloadChecked(ref, file, MAX[field]);
        return file;
      }
      if ((await hashFile(local)) !== ref.sha256)
        throw new DownloadError(`${field} does not have the hash in the manifest`);
      return resolve(local);
    };
    const zkeyFile = await get('provingKey');
    const ptauFile = await get('ptau');
    result.ptauName = PTAU_FILES[await hashFile(ptauFile, 'blake2b512')] ?? null;
    if ((await stat(zkeyFile)).size > MAX.provingKey) throw new Unknown('The proving key is too large.');
    const zkey = readZkey(new Uint8Array(await readFile(zkeyFile)));

    const checked = await sandboxed(
      'Check proving key',
      ['node', snarkjs, 'zkey', 'verify', '/in/circuit.r1cs', '/in/setup.ptau', '/in/final.zkey'],
      { [r1cs]: '/in/circuit.r1cs', [ptauFile]: '/in/setup.ptau', [zkeyFile]: '/in/final.zkey' },
      { NO_COLOR: '1' },
    );
    if (checked.code === 0 && checked.log.includes('ZKey Ok!')) {
      result.keyHash = keyHash(zkey.key);
      result.contributions = zkey.contributions.map((c) => ({ name: printable(c.name ?? ''), beacon: c.type === 1 }));
      return result;
    }
    const invalid = /INVALID(\(\d+\))?:\s*(.{1,120})/.exec(checked.log);
    if (!invalid) throw new Unknown('snarkjs stopped without a result. The log has the reason.');
    // This message only means that a hash stored in the file differs. Compare the keys themselves before saying more.
    if (invalid[2]!.includes('Circuit does not match')) {
      const fresh = await sandboxed(
        'Make a fresh proving key',
        ['node', snarkjs, 'groth16', 'setup', '/in/circuit.r1cs', '/in/setup.ptau', '/out/fresh.zkey'],
        { [r1cs]: '/in/circuit.r1cs', [ptauFile]: '/in/setup.ptau' },
        { NO_COLOR: '1' },
      );
      if (fresh.code !== 0) throw new Unknown('A fresh proving key could not be made. The log has the reason.');
      step('Compare proving keys');
      const [published, made] = await Promise.all([zkeyFile, join(fresh.out, 'fresh.zkey')].map((f) => readFile(f)));
      const same = sameSetup(new Uint8Array(published!), new Uint8Array(made!));
      if (same === null) throw new Unknown('The proving key is too large to compare with a fresh one.');
      if (same) {
        result.keyHash = keyHash(zkey.key);
        result.transcriptProblem =
          'The proving key belongs to the circuit, but the circuit hash stored in its transcript is not the one we compute. So we cannot say how many people contributed.';
        return result;
      }
    }
    result.problem = {
      kind: invalid[1] ? 'bad-transcript' : 'wrong-circuit',
      reason: `snarkjs says: ${invalid[2]!.trim()}.`,
    };
    return result;
  } catch (e) {
    const expected = [Unknown, UnsupportedError, DownloadError, BinFileError].some((t) => e instanceof t);
    if (!expected) throw e;
    result.problem = { kind: 'unknown', reason: (e as Error).message };
    return result;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const printable = (s: string): string => s.replace(/[^\x20-\x7e]/g, '?').slice(0, 80);
