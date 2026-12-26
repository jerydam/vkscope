import { readFileSync } from 'node:fs';
import { StrKey, xdr } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import {
  exitCode,
  publicReport,
  readZkey,
  toMarkdown,
  toText,
  type CheckId,
  type CurveName,
  type Report,
} from '@vkscope/core';
import { buildReport, describeSigners } from '../src/index.js';

const fixtures = new URL('../../../fixtures/', import.meta.url);
const read = (path: string) => new Uint8Array(readFileSync(new URL(path, fixtures)));
const contract = StrKey.encodeContract(new Uint8Array(32).fill(7));
const admin = StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(9));

const sym = (s: string) => xdr.ScVal.scvSymbol(s);
const bytes = (b: Uint8Array) => xdr.ScVal.scvBytes(b);
const variant = (name: string, ...rest: xdr.ScVal[]) => xdr.ScVal.scvVec([sym(name), ...rest]);
const entry = (key: xdr.ScVal, val: xdr.ScVal) => new xdr.ScMapEntry({ key, val });

/** The value soroban-sdk stores for the fixture's VerificationKey struct: a map sorted by field name. */
function vk(curve: CurveName, n: number): xdr.ScVal {
  const { key } = readZkey(read(`keys/${curve}/c${n}.zkey`));
  return xdr.ScVal.scvMap([
    entry(sym('alpha'), bytes(key.alpha)),
    entry(sym('beta'), bytes(key.beta)),
    entry(sym('delta'), bytes(key.delta)),
    entry(sym('gamma'), bytes(key.gamma)),
    entry(sym('ic'), xdr.ScVal.scvVec(key.ic.map(bytes))),
  ]);
}

function report(
  wasm: string,
  storage: xdr.ScMapEntry[] = [],
  persistent: { key: xdr.ScVal; val: xdr.ScVal }[] | null = [],
  network = 'testnet',
): Report {
  return buildReport(network, {
    contract,
    ledger: 1,
    wasm: read(wasm),
    wasmHash: '00'.repeat(32),
    codeOwner: null,
    storage,
    persistent,
  });
}
const check = (r: Report, id: CheckId) => {
  const c = r.checks.find((x) => x.id === id);
  if (!c) throw new Error(`${id} is missing`);
  return [c.status, c.finding];
};

describe.each<CurveName>(['bn254', 'bls12-381'])('Groth16 on %s', (curve) => {
  const instance = (n: number) => [entry(variant('Vk'), vk(curve, n))];

  it('reads a key from instance storage', () => {
    const r = report(`wasm/groth16-${curve}-instance.wasm`, instance(1));
    expect(r.classification.kind).toBe('groth16-verifier');
    expect(r.keys).toMatchObject([{ system: 'groth16', curve, location: 'instance', publicInputs: 1 }]);
    expect(check(r, 'VKS001')).toEqual(['proven', 'expected']);
    expect(check(r, 'VKS002')).toEqual(['proven', 'expected']);
    expect(check(r, 'VKS003')).toEqual(['proven', 'expected']);
    expect(check(r, 'VKS006')).toEqual(['proven', 'expected']);
    expect(check(r, 'VKS007')).toEqual(['proven', 'expected']);
  });

  it('proves a missing phase 2 contribution', () => {
    const r = report(`wasm/groth16-${curve}-instance.wasm`, instance(0));
    expect(check(r, 'VKS002')).toEqual(['proven', 'critical']);
    expect(exitCode(r)).toBe(1);
  });

  it('reads every key of a registry', () => {
    const entries = [1, 3].map((n) => ({ key: variant('Circuit', xdr.ScVal.scvU32(n)), val: vk(curve, n) }));
    const r = report(`wasm/groth16-${curve}-registry.wasm`, [], entries);
    expect(r.keys.map((k) => k.location)).toEqual(['persistent', 'persistent']);
    expect(new Set(r.keys.map((k) => k.hash)).size).toBe(2);
  });

  it('says unknown when persistent entries were not read', () => {
    const r = report(`wasm/groth16-${curve}-registry.wasm`, [], null);
    expect(r.keys).toEqual([]);
    expect(check(r, 'VKS001')[0]).toBe('unknown');
    expect(check(r, 'VKS002')[0]).toBe('unknown');
    expect(exitCode(r)).toBe(3);
  });

  it('reads a key from the Wasm', () => {
    const r = report(`wasm/groth16-${curve}-embedded.wasm`);
    expect(r.keys).toMatchObject([{ location: 'wasm-data', curve }]);
    expect(check(r, 'VKS006')).toEqual(['proven', 'expected']);
  });

  it('reports a key supplied by the caller', () => {
    const r = report(`wasm/groth16-${curve}-argument.wasm`);
    expect(r.keys).toEqual([]);
    expect(check(r, 'VKS012')).toEqual(['proven', 'notice']);
  });

  it('names the functions that may change the key or code, without claiming who may', () => {
    const storage = [
      ...instance(1),
      entry(
        variant('Admin'),
        xdr.ScVal.scvAddress(
          xdr.ScAddress.scAddressTypeAccount(xdr.PublicKey.publicKeyTypeEd25519(StrKey.decodeEd25519PublicKey(admin))),
        ),
      ),
    ];
    const r = report(`wasm/groth16-${curve}-instance-admin.wasm`, storage);
    for (const [id, fn] of [
      ['VKS006', 'set_vk'],
      ['VKS007', 'upgrade'],
    ] as const) {
      expect(check(r, id)[0]).toBe('unknown');
      const text = JSON.stringify(r.checks.find((c) => c.id === id));
      expect(text).toContain(fn);
      expect(text).toContain(admin);
    }
  });

  it('rejects a damaged key instead of guessing', () => {
    const key = readZkey(read(`keys/${curve}/c1.zkey`)).key;
    const bad = Uint8Array.from(key.alpha);
    bad[bad.length - 1]! ^= 1;
    const map = xdr.ScVal.scvMap([
      entry(sym('alpha'), bytes(bad)),
      entry(sym('beta'), bytes(key.beta)),
      entry(sym('delta'), bytes(key.delta)),
      entry(sym('gamma'), bytes(key.gamma)),
      entry(sym('ic'), xdr.ScVal.scvVec(key.ic.map(bytes))),
    ]);
    const r = report(`wasm/groth16-${curve}-instance.wasm`, [entry(variant('Vk'), map)]);
    expect(r.keys).toEqual([]);
    expect(check(r, 'VKS002')[0]).toBe('unknown');
  });
});

describe('third-party verifiers', () => {
  it('recognises the RISC Zero verifier by its official key', () => {
    const r = report('third-party/risc0.wasm');
    expect(r.classification.kind).toBe('risc0-verifier');
    expect(r.keys).toHaveLength(1);
    expect(check(r, 'VKS002')).toEqual(['proven', 'expected']);
  });
  it('reads an UltraHonk key and skips the Groth16 checks', () => {
    const r = report('third-party/ultrahonk.wasm', [entry(sym('vk'), bytes(read('ultrahonk/simple_circuit.vk')))]);
    expect(r.classification.kind).toBe('ultrahonk-verifier');
    expect(r.keys).toMatchObject([{ system: 'ultrahonk', publicInputs: 1 }]);
    for (const id of ['VKS002', 'VKS003', 'VKS004', 'VKS009'] as const) expect(check(r, id)[0]).toBe('not-applicable');
    expect(check(r, 'VKS011')[0]).toBe('unknown');
    // Its header counts 10 inputs. The circuit declares two.
    expect(
      report('third-party/ultrahonk.wasm', [entry(sym('vk'), bytes(read('ultrahonk/tornado.vk')))]).keys[0]
        ?.publicInputs,
    ).toBe(2);
  });
});

describe('contracts that are not ZK verifiers', () => {
  it.each([
    ['bls-signature', 'other-pairing'],
    ['drand', 'other-pairing'],
    ['poseidon', 'unclassified'],
    ['token', 'none'],
  ])('%s', (name, kind) => {
    const r = report(`wasm/${name}.wasm`);
    expect(r.classification.kind).toBe(kind);
    expect(r.keys).toEqual([]);
    expect(r.checks.some((c) => c.finding === 'critical')).toBe(false);
  });
});

describe('disclosure and wording', () => {
  const bad = report('wasm/groth16-bn254-instance.wasm', [entry(variant('Vk'), vk('bn254', 0))], [], 'mainnet');
  it('withholds a critical mainnet finding until review', () => {
    expect(publicReport(bad, false)).toEqual({ underReview: true, network: 'mainnet', contract });
    expect(publicReport(bad, true)).toBe(bad);
    expect(publicReport({ ...bad, network: 'testnet' }, false)).toMatchObject({
      network: 'testnet',
      checks: bad.checks,
    });
  });
  it('never calls anything safe, and always states the limits', () => {
    const good = report('wasm/groth16-bn254-instance.wasm', [entry(variant('Vk'), vk('bn254', 1))]);
    for (const text of [toText(good), toMarkdown(good), toText(bad)]) {
      expect(text).not.toMatch(/\b(safe|secure|audited|trusted|score)\b/i);
      expect(text).toMatch(/bug/i);
    }
  });
});

describe('describeSigners', () => {
  it.each([
    [1, 0, [], 'single key'],
    [0, 0, [], 'locked'],
    [1, 2, [1, 1], 'at least 2 of 3'],
    [1, 1, [1], 'one of 2 keys'],
    [1, 5, [1], 'locked'],
  ])('master %i, medium %i, signers %j', (master, medium, signers, text) => {
    expect(describeSigners(master, medium, signers)).toContain(text);
  });
});
