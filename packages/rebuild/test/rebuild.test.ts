import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyRebuild,
  exitCode,
  keyHash,
  parseManifest,
  parseUltraHonk,
  readZkey,
  sameSetup,
  type CurveName,
  type Manifest,
  type Report,
} from '@vkscope/core';
import { checkSandbox, rebuild, toolsDir } from '../src/index.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const fixtures = join(root, 'fixtures');
const work = mkdtempSync(join(tmpdir(), 'rebuild-test-'));
afterAll(() => rmSync(work, { recursive: true }));
const read = (p: string) => new Uint8Array(readFileSync(p));
const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');

beforeAll(async () => {
  expect(await checkSandbox(toolsDir())).toBeNull();
});

const key = (curve: CurveName, n: number) => keyHash(readZkey(read(join(fixtures, `keys/${curve}/c${n}.zkey`))).key);

function manifest(curve: CurveName, zkey: string, change: Partial<Manifest> = {}): Manifest {
  const r = parseManifest({
    version: 1,
    contract: `C${'A'.repeat(55)}`,
    network: 'testnet',
    repository: 'https://github.com/example/example',
    commit: '0'.repeat(40),
    system: 'groth16',
    curve,
    circuit: 'multiplier.circom',
    compiler: { name: 'circom', version: '2.2.3' },
    provingKey: { url: 'https://github.com/x', sha256: sha(zkey) },
    ptau: { url: 'https://github.com/y', sha256: sha(join(fixtures, `keys/${curve}/setup.ptau`)) },
    ...change,
  });
  if (!r.ok) throw new Error(r.errors.join('\n'));
  return r.manifest;
}
const groth = (curve: CurveName, zkey: string, change: Partial<Manifest> = {}, source = join(fixtures, 'circuits')) =>
  rebuild(manifest(curve, zkey, change), {
    source,
    files: { provingKey: zkey, ptau: join(fixtures, `keys/${curve}/setup.ptau`) },
  });

const deployed = (hash: string): Report => ({
  schema: 1,
  tool: { name: 't', version: '0' },
  network: 'testnet',
  contract: `C${'A'.repeat(55)}`,
  wasmHash: '',
  ledger: 1,
  classification: { kind: 'groth16-verifier', curves: ['bn254'], confidence: 'high', reasons: [] },
  keys: [{ hash, system: 'groth16', curve: 'bn254', location: 'instance', path: 'Vk', publicInputs: 1 }],
  checks: [],
  notes: [],
}) as unknown as Report; // prettier-ignore
const outcome = (r: Report, id: string) => {
  const c = r.checks.find((x) => x.id === id);
  return c && [c.status, c.finding];
};

/** Where a section of a .zkey starts. */
function sectionAt(b: Uint8Array, id: number): number {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let at = 12; ; at += 12 + Number(v.getBigUint64(at + 4, true))) if (v.getUint32(at, true) === id) return at + 12;
}

describe.each<CurveName>(['bn254', 'bls12-381'])('Circom on %s', (curve) => {
  const zkey = (n: number) => join(fixtures, `keys/${curve}/c${n}.zkey`);

  it('recognises the same setup after contributions, and any changed section', () => {
    const fresh = read(zkey(0));
    for (const n of [0, 1, 2, 3]) expect(sameSetup(read(zkey(n)), fresh)).toBe(true);
    const point = curve === 'bn254' ? 64 : 96;
    for (const id of [3, 5, 6, 8, 9]) {
      const changed = read(zkey(1));
      const at = sectionAt(changed, id);
      // Still a valid point, but the wrong one: alpha from the header.
      const alpha = sectionAt(changed, 2) + 4 + point / 2 + 4 + 32 + 12;
      changed.copyWithin(at, alpha, alpha + point);
      expect(sameSetup(changed, fresh), `section ${id}`).toBe(false);
    }
  });

  it('does not call a circuit wrong when only the stored circuit hash differs', async () => {
    const file = join(work, `${curve}-hash.zkey`);
    const changed = read(zkey(0));
    changed[sectionAt(changed, 10)]! ^= 1;
    writeFileSync(file, changed);
    const r = await groth(curve, file);
    expect(r.steps.at(-2)!.log).toContain('Circuit does not match');
    expect(r).toMatchObject({ keyHash: key(curve, 0), problem: null, contributions: null });
    const report = applyRebuild(deployed(key(curve, 0)), r);
    expect(outcome(report, 'VKS005')).toEqual(['proven', 'expected']);
    expect(outcome(report, 'VKS004')).toEqual(['unknown', null]);
  });

  it('matches the right circuit, with several contributions', async () => {
    const r = await groth(curve, zkey(3));
    expect(r.problem).toBeNull();
    expect(r.keyHash).toBe(key(curve, 3));
    expect(r.contributions).toEqual([
      { name: 'first', beacon: false },
      { name: 'second', beacon: false },
      { name: 'beacon', beacon: true },
    ]);
    expect(r.ptauName).not.toBeNull();
    const report = applyRebuild(deployed(key(curve, 3)), r);
    expect(outcome(report, 'VKS005')).toEqual(['proven', 'expected']);
    expect(outcome(report, 'VKS004')).toEqual(['proven', 'expected']);
    expect(exitCode(report)).toBe(0);
    // The same files do not vouch for another deployed key.
    const other = applyRebuild(deployed(key(curve, 1)), r);
    expect(outcome(other, 'VKS005')).toEqual(['proven', 'mismatch']);
    expect(exitCode(other)).toBe(1);
  });

  it('notes a single contribution', async () => {
    const report = applyRebuild(deployed(key(curve, 1)), await groth(curve, zkey(1)));
    expect(outcome(report, 'VKS005')).toEqual(['proven', 'expected']);
    expect(outcome(report, 'VKS004')).toEqual(['proven', 'notice']);
  });

  it('reports a deployed key without contributions as critical', async () => {
    const report = applyRebuild(deployed(key(curve, 0)), await groth(curve, zkey(0)));
    expect(outcome(report, 'VKS004')).toEqual(['proven', 'critical']);
  });

  it('rejects the wrong circuit', async () => {
    const r = await groth(curve, zkey(1), { circuit: 'other.circom' });
    expect(r.problem?.kind).toBe('wrong-circuit');
    expect(outcome(applyRebuild(deployed(key(curve, 1)), r), 'VKS005')).toEqual(['proven', 'mismatch']);
  });

  it('rejects a tampered transcript', async () => {
    const bytes = Buffer.from(readFileSync(zkey(3)));
    let at = 12;
    for (let i = 0; i < bytes.readUInt32LE(8); i++) {
      if (bytes.readUInt32LE(at) === 10) break;
      at += 12 + Number(bytes.readBigUInt64LE(at + 4));
    }
    bytes[at + 12 + 64 + 4 + 20]! ^= 1;
    const file = join(work, `tampered-${curve}.zkey`);
    writeFileSync(file, bytes);
    const r = await groth(curve, file);
    expect(r.keyHash).toBeNull();
    expect(r.problem?.kind).not.toBe('wrong-circuit');
    expect(outcome(applyRebuild(deployed(key(curve, 3)), r), 'VKS005')).toEqual(['unknown', null]);
  });
});

describe('inconclusive rebuilds stay unknown', () => {
  const zkey = join(fixtures, 'keys/bn254/c1.zkey');
  const expectUnknown = (r: Awaited<ReturnType<typeof rebuild>>, reason: RegExp) => {
    expect(r.problem).toMatchObject({ kind: 'unknown', reason: expect.stringMatching(reason) as string });
    const report = applyRebuild(deployed(key('bn254', 1)), r);
    expect(outcome(report, 'VKS005')).toEqual(['unknown', null]);
    expect(exitCode(report)).toBe(3);
  };
  it('unknown compiler version', async () => {
    expectUnknown(await groth('bn254', zkey, { compiler: { name: 'circom', version: '2.0.0' } }), /not in our list/);
  });
  it('no published proving key', async () => {
    const m = manifest('bn254', zkey);
    delete m.provingKey;
    expectUnknown(await rebuild(m, { source: join(fixtures, 'circuits') }), /No proving key/);
  });
  it('a proving key that is not the one in the manifest', async () => {
    const m = manifest('bn254', zkey);
    const r = await rebuild(m, {
      source: join(fixtures, 'circuits'),
      files: { provingKey: join(fixtures, 'keys/bn254/c3.zkey'), ptau: join(fixtures, 'keys/bn254/setup.ptau') },
    });
    expectUnknown(r, /hash in the manifest/);
  });
  it('a circuit that does not compile', async () => {
    const dir = mkdtempSync(join(work, 'bad-'));
    writeFileSync(join(dir, 'multiplier.circom'), 'this is not circom');
    expectUnknown(await groth('bn254', zkey, {}, dir), /did not compile/);
  });
  it('a circuit that is a link to a file outside the source', async () => {
    const dir = mkdtempSync(join(work, 'link-'));
    symlinkSync('/etc/passwd', join(dir, 'multiplier.circom'));
    const r = await groth('bn254', zkey, {}, dir);
    expectUnknown(r, /did not compile/);
    expect(JSON.stringify(r.steps)).not.toContain('root:');
  });
});

describe('Noir', () => {
  const source = mkdtempSync(join(work, 'noir-'));
  mkdirSync(join(source, 'circuit/src'), { recursive: true });
  writeFileSync(join(source, 'circuit/Nargo.toml'), '[package]\nname = "simple_circuit"\ntype = "bin"\nauthors = [""]\n[dependencies]\n'); // prettier-ignore
  writeFileSync(join(source, 'circuit/src/main.nr'), 'fn main(x: Field, y: pub Field) {\n    assert(x != y);\n}\n');
  const noir = (change: Partial<Manifest> = {}) => {
    const m = manifest('bn254', join(fixtures, 'keys/bn254/c1.zkey'), {
      system: 'ultrahonk',
      circuit: 'circuit',
      compiler: { name: 'nargo', version: '1.1.0', backend: '6.1.0' },
      ...change,
    });
    return rebuild(m, { source });
  };
  it('derives the same key as a published build', async () => {
    const published = parseUltraHonk(read(join(fixtures, 'ultrahonk/simple_circuit.vk')))!;
    const r = await noir();
    expect(r.problem).toBeNull();
    expect(r.keyHash).toBe(keyHash(published));
    const report = applyRebuild(deployed(keyHash(published)), r);
    expect(outcome(report, 'VKS005')).toEqual(['proven', 'expected']);
    expect(outcome(report, 'VKS004')).toBeUndefined();
  });
  it('does not run with an unlisted backend', async () => {
    const r = await noir({ compiler: { name: 'nargo', version: '1.1.0', backend: '0.87.0' } });
    expect(r.problem?.reason).toMatch(/not in our list/);
  });
});
