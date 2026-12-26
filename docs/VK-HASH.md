# Key hash format

A key hash identifies a verifying key. Two contracts with the same hash accept proofs for the same circuit and setup. We checked for an existing format first: Pyre plans to hash keys but had not published a format when checked, and RISC Zero's digest is specific to its own system.

`hash = SHA-256(preimage)`, written as lowercase hex.

## Preimage

A _tag_ is one length byte followed by that many ASCII bytes.

| Order | Groth16                                                 | UltraHonk                                                              |
| ----- | ------------------------------------------------------- | ---------------------------------------------------------------------- |
| 1     | tag `vkscope/vk/v1`                                     | tag `vkscope/vk/v1`                                                    |
| 2     | tag `groth16`                                           | tag `ultrahonk`                                                        |
| 3     | tag `bn254` or `bls12-381`                              | tag `bn254`                                                            |
| 4     | number of `ic` points, 4 bytes big-endian               | tag `bb-0.87` or `bb-6`                                                |
| 5     | `alpha`, `beta`, `gamma`, `delta`, then each `ic` point | the key file exactly as `bb write_vk` writes it (1,760 or 1,888 bytes) |

RISC Zero verifiers use the Groth16 format on `bn254`.

## Points

Points use Stellar's host encoding ([CAP-0059](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0059.md), [CAP-0074](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0074.md)): uncompressed and big-endian.

|            | BN254                                  | BLS12-381                        |
| ---------- | -------------------------------------- | -------------------------------- |
| Coordinate | 32 bytes                               | 48 bytes                         |
| G1         | `x ‖ y`, 64 bytes                      | `x ‖ y`, 96 bytes                |
| G2         | `x.c1 ‖ x.c0 ‖ y.c1 ‖ y.c0`, 128 bytes | same order, 192 bytes            |
| Infinity   | all zero                               | first byte `0x40`, the rest zero |

snarkjs JSON writes each G2 coordinate as `[c0, c1]`, so the two parts must be swapped.

Only valid keys have a hash. Every point must be on the curve and in the right subgroup, and `alpha`, `beta`, `gamma` and `delta` must not be infinity.

## Test vectors

[`fixtures/vk-hash-vectors.json`](../fixtures/vk-hash-vectors.json) has the full preimages. The source files are in this repository.

| Key                                    | Hash                                                               |
| -------------------------------------- | ------------------------------------------------------------------ |
| `fixtures/keys/bn254/c1.key.bin`       | `9634354587158c65471011cffbdeff99a9214c9bd678b6b2691066ca1e00a520` |
| `fixtures/keys/bls12-381/c1.key.bin`   | `e24bf6c23cc1250de7f1147c518b09fc39ea8db1e526e67743ee0bc594e8ed41` |
| `fixtures/ultrahonk/simple_circuit.vk` | `74af363632072f2017f95b388d28d893ce95eaaf4ec20ec7478df77c72028d84` |

The `.key.bin` files hold the packed points, without the tags or count:

```bash
(printf '\x0dvkscope/vk/v1\x07groth16\x05bn254\x00\x00\x00\x02'; cat fixtures/keys/bn254/c1.key.bin) | sha256sum
```
