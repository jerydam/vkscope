import { describe, expect, it } from 'vitest';
import { takesLooseKey } from '../src/index.js';

const args = (...types: string[]) => types.map((type) => ({ type }));

describe('takesLooseKey', () => {
  it('finds a key passed as separate points after a proof', () => {
    const proof = ['BytesN<64>', 'BytesN<128>', 'BytesN<64>'];
    const key = ['BytesN<64>', 'BytesN<128>', 'BytesN<128>', 'BytesN<128>', 'Vec<BytesN<64>>'];
    expect(takesLooseKey(args(...proof, ...key, 'Vec<BytesN<32>>', 'String'))).toBe(true);
    expect(takesLooseKey(args(...proof, 'Vec<BytesN<32>>'))).toBe(false);
  });
  it('ignores mixed curves and signature arguments', () => {
    expect(takesLooseKey(args('BytesN<64>', 'BytesN<192>', 'BytesN<192>', 'BytesN<192>', 'Vec<BytesN<64>>'))).toBe(
      false,
    );
    expect(takesLooseKey(args('Bytes', 'BytesN<96>', 'BytesN<192>'))).toBe(false);
  });
});
