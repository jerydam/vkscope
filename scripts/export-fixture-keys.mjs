// Writes each fixture key as packed host-encoded bytes (alpha, beta, gamma, delta, ic) for the Rust contracts.
import { readFileSync, writeFileSync } from 'node:fs';
import { concat, readZkey, toHex } from '../packages/core/dist/index.js';

for (const curve of ['bn254', 'bls12-381']) {
  const dir = new URL(`../fixtures/keys/${curve}/`, import.meta.url);
  for (const n of [0, 1, 3]) {
    const { key } = readZkey(readFileSync(new URL(`c${n}.zkey`, dir)));
    writeFileSync(new URL(`c${n}.key.bin`, dir), concat(key.alpha, key.beta, key.gamma, key.delta, ...key.ic));
  }
  // The proof for c1, in the same encoding: a, b, c, then the public input as 32 bytes.
  const size = curve === 'bn254' ? 64 : 96;
  const p = JSON.parse(readFileSync(new URL('c1.proof.json', dir)));
  const n = (x) => Buffer.from(BigInt(x).toString(16).padStart(size, '0'), 'hex');
  const [pub] = JSON.parse(readFileSync(new URL('c1.public.json', dir)));
  const bytes = concat(
    ...[p.pi_a[0], p.pi_a[1], p.pi_b[0][1], p.pi_b[0][0], p.pi_b[1][1], p.pi_b[1][0], p.pi_c[0], p.pi_c[1]].map(n),
    Buffer.from(BigInt(pub).toString(16).padStart(64, '0'), 'hex'),
  );
  writeFileSync(new URL('c1.proof.bin', dir), bytes);
  console.log(curve, 'proof', bytes.length, toHex(bytes.slice(-4)));
}
