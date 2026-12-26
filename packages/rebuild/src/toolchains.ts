import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';

/**
 * The only tools a submission can choose. Each file is checked against its hash before every job, so a job
 * that changed one would be noticed. Paths are inside the toolchain folder, mounted read-only as /tools.
 */
interface Tool {
  path: string;
  sha256: string;
}
export const TOOLS = {
  circom: {
    '2.2.3': { path: 'bin/circom', sha256: '85342c7ff332d948df7c0c50ecf201e6129349aef550ce873f3c811b79fe53a3' },
  },
  nargo: {
    '1.1.0': { path: 'noir/nargo', sha256: '573511c0f18f6eb08f47800fedba075dc4c282b2f96a5bc55bae55f6399063a4' },
  },
  bb: { '6.1.0': { path: 'bb/bb', sha256: '8126db555c9989aae4374f9a661284894dc044fe6f37058b02922c7fcd1d1a74' } },
  snarkjs: {
    '0.8.1': {
      path: 'snarkjs/node_modules/snarkjs/build/cli.cjs',
      sha256: 'a8a7e27300dd902ddf415f02698711846a2b13dcbe4f712220fe124a6a95fe24',
    },
  },
} satisfies Record<string, Record<string, Tool>>;

/** Barretenberg's setup points. Enough for circuits of up to 2^17 gates. */
export const CRS = {
  path: 'crs/.bb-crs/bn254_g1.dat',
  sha256: '3718ffbed583d8a279ccb2545196d5618e3fd97512b65aa051d2ebd0f57fb999',
};
export const LIBRARIES: Record<string, string> = { 'circomlib@2.0.5': 'snarkjs/node_modules/circomlib' };
export const SNARKJS = '0.8.1';

export class UnsupportedError extends Error {
  override name = 'UnsupportedError';
}

export async function hashFile(path: string, algorithm: 'sha256' | 'blake2b512' = 'sha256'): Promise<string> {
  const hash = createHash(algorithm);
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}

export const toolsDir = (): string => resolve(process.env['VKSCOPE_TOOLS'] ?? '.tools');

/** Checks a tool and returns its path inside the sandbox. */
export async function tool(dir: string, name: keyof typeof TOOLS, version: string): Promise<string> {
  const versions: Record<string, Tool> = TOOLS[name];
  const t = Object.hasOwn(versions, version) ? versions[version] : undefined;
  if (!t)
    throw new UnsupportedError(`${name} ${version} is not in our list. We have ${Object.keys(versions).join(', ')}`);
  await checkFile(dir, t);
  return `/tools/${t.path}`;
}
export async function checkFile(dir: string, t: Tool): Promise<void> {
  const file = join(dir, t.path);
  if (!existsSync(file)) throw new Error(`${t.path} is missing from ${dir}. Run scripts/install-tools.sh`);
  if ((await hashFile(file)) !== t.sha256) throw new Error(`${t.path} does not have the expected hash`);
}
