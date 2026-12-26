import { readdirSync, readFileSync } from 'node:fs';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  analyseWasm,
  BinFileError,
  CURVES,
  decodePoint,
  extractFromData,
  fromPackedBytes,
  parseMeta,
  parseSpec,
  parseWasm,
  readPtau,
  readR1cs,
  readZkey,
  WasmError,
} from '../src/index.js';

const wasmDir = new URL('../../../fixtures/wasm/', import.meta.url);
const samples = readdirSync(wasmDir)
  .filter((f) => f.endsWith('.wasm'))
  .map((f) => new Uint8Array(readFileSync(new URL(f, wasmDir))));

/** A valid file with a few bytes changed and possibly cut short. */
const damaged = (sources: Uint8Array[]) =>
  fc
    .tuple(
      fc.constantFrom(...sources),
      fc.array(fc.tuple(fc.nat(), fc.nat(255)), { maxLength: 8 }),
      fc.option(fc.nat(), { nil: undefined }),
    )
    .map(([src, edits, cut]) => {
      const b = Uint8Array.from(src);
      for (const [at, v] of edits) b[at % b.length] = v;
      return cut === undefined ? b : b.subarray(0, cut % b.length);
    });

const only =
  (type: new (...a: never[]) => Error, f: (b: Uint8Array) => unknown) =>
  (b: Uint8Array): void => {
    try {
      f(b);
    } catch (e) {
      expect(e).toBeInstanceOf(type);
    }
  };

describe('parsers reject bad input with a known error', () => {
  it('Wasm, random bytes after the header', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 400 }), (b) =>
        only(WasmError, parseWasm)(Uint8Array.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...b])),
      ),
      { numRuns: 3000 },
    );
  });
  it('Wasm, damaged contracts', () => {
    fc.assert(
      fc.property(damaged(samples), (b) =>
        only(WasmError, (x) => {
          const m = parseWasm(x);
          parseSpec(m);
          parseMeta(m);
        })(b),
      ),
      { numRuns: 1500 },
    );
  });
  it('the whole analysis', () => {
    fc.assert(fc.property(damaged(samples), only(WasmError, analyseWasm)), { numRuns: 60 });
  });
  it('snarkjs files', () => {
    const keys = new URL('../../../fixtures/keys/', import.meta.url);
    for (const [name, read] of [
      ['c3.zkey', readZkey],
      ['setup.ptau', readPtau],
      ['multiplier.r1cs', readR1cs],
    ] as const) {
      const src = ['bn254', 'bls12-381'].map((c) => new Uint8Array(readFileSync(new URL(`${c}/${name}`, keys))));
      fc.assert(fc.property(damaged(src), only(BinFileError, read)), { numRuns: 400 });
    }
  });
  it('points and packed keys never throw', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 2000 }), (b) => {
        fromPackedBytes(b);
        extractFromData([{ address: 0, bytes: b }], ['bn254', 'bls12-381']);
        for (const c of ['bn254', 'bls12-381'] as const) for (const g of ['g1', 'g2'] as const) decodePoint(c, g, b);
      }),
      { numRuns: 200 },
    );
  });
  it('points made of zero, small and boundary coordinates never throw', () => {
    for (const [curve, size] of [
      ['bn254', 32],
      ['bls12-381', 48],
    ] as const) {
      const p = CURVES[curve].p;
      const coordinate = fc
        .constantFrom(0n, 1n, 2n, 3n, p - 1n, p, p + 1n)
        .map((n) => Buffer.from(n.toString(16).padStart(size * 2, '0'), 'hex'));
      for (const [group, count] of [
        ['g1', 2],
        ['g2', 4],
      ] as const) {
        fc.assert(
          fc.property(fc.array(coordinate, { minLength: count, maxLength: count }), (c) => {
            decodePoint(curve, group, Uint8Array.from(Buffer.concat(c)));
          }),
          { numRuns: 300 },
        );
      }
    }
  });
  it('declared sizes cannot force large allocations', () => {
    const huge = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 2, 5, 0xff, 0xff, 0xff, 0xff, 0x0f];
    expect(() => parseWasm(Uint8Array.from(huge))).toThrow(WasmError);
    expect(() => parseWasm(new Uint8Array(5 * 1024 * 1024))).toThrow(WasmError);
  });
});
