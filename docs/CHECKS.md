# Checks

Each check returns **proven**, **claimed**, **unknown** or **not applicable**. A proven or claimed result also says whether it is expected, worth noticing, or critical. An unknown never counts as a pass or a failure.

A Groth16 verifier accepts a proof `(A, B, C)` for public inputs `x₁…xₙ` when

```
e(−A, B) · e(alpha, beta) · e(L, gamma) · e(C, delta) = 1,   L = ic[0] + Σ xᵢ · ic[i]
```

This is the equation in Stellar's [reference verifier](https://github.com/stellar/soroban-examples/tree/2c482d3eafba836731fcde04569bf07aeac0aeaa/groth16_verifier), from [Groth 2016](https://eprint.iacr.org/2016/260), section 3.2.

## VKS002: phase 2 contribution

`snarkjs groth16 setup` starts phase 2 with `gamma` and `delta` both equal to the G2 generator. Each contribution multiplies `delta` by a secret. If nobody contributed, `delta = gamma`.

**Forgery.** Suppose `delta = k·gamma` for a known `k`. For any public inputs, take `A = alpha`, `B = beta`, `C = −k⁻¹·L`. The first two pairings cancel, and

```
e(L, gamma) · e(−k⁻¹·L, k·gamma) = e(L, gamma) · e(L, gamma)⁻¹ = 1
```

No witness or secret is needed, so anyone can prove anything. We test `k` from −64 to 64.

| Result | When                                         | Finding                                                                                        |
| ------ | -------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Proven | `delta = k·gamma` for a small `k`            | critical                                                                                       |
| Proven | `delta` is the generator, but `gamma` is not | notice. No secret is in `delta`, but this forgery needs the ratio to `gamma`, which is unknown |
| Proven | neither                                      | expected. This does not show who contributed                                                   |

[`fixtures/contracts/groth16/src/test.rs`](../fixtures/contracts/groth16/src/test.rs) forges proofs against our own contract in a local test, on both curves, and shows that the forgery fails after one contribution. snarkjs 0.8.1 also refuses to export such a key, with the message "Proofs can be forged". We never test this on a contract we do not own.

## VKS003: public phase 1

Phase 2 does not change `alpha` and `beta`. If both equal the values in a published Powers of Tau file, the key started from that ceremony or from a file that copies those two points. [`known-setups.ts`](../packages/core/src/known-setups.ts) lists the files, their hashes and both points. No match is **unknown**: the ceremony may be one we do not know.

This does not check the other powers. That needs the `.zkey` (VKS004).

## VKS004: phase 2 transcript

Needs a published `.zkey`, which snarkjs checks against the circuit and the `.ptau`. The number of contributions is what the transcript shows. It cannot prove that contributors were different people, or that anyone deleted their secret.

A `.zkey` also stores a hash of its circuit. If snarkjs only objects to that hash, we do not call the circuit wrong. We make a fresh proving key and compare: the parts that depend on the circuit must be equal byte for byte, and pairings over random combinations check the two parts that contributions divide by `delta`. If all agree, the key belongs to the circuit (VKS005), and the transcript stays unknown.

## VKS009: unused public inputs

If `ic[i]` is the point at infinity, `xᵢ · ic[i]` is infinity for every `xᵢ`, so `L` does not depend on that input. Someone can change it and the proof stays valid. This happens when a circuit declares a public input and never uses it. If `ic[0]` alone is infinity, no input is ignored.

## VKS006 and VKS007: who can change things

A contract can replace its own code only through `update_current_contract_wasm` (`l.6`) or `update_current_contract_executable_ref` (`l.j`), and can write storage only through `put_contract_data` (`l._`). Host functions must be imported.

We decode every function and follow every call. An indirect call counts as reaching every function in a table, so the result can only include too much.

- **Cannot reach** is therefore proven. A key in storage that only the constructor can write is fixed, because the constructor runs once.
- **Can reach** shows a possibility, not who may use it. We report unknown, with the functions and any stored admin address as hints.
- With a CAP-85 reference, another contract decides the code. That is proven from the instance.

For an address, the ledger shows whether it is a contract, or an account with one key, several keys, or no way to reach its threshold.

## VKS011: hidden inputs

UltraHonk has a zero-knowledge flavour and one that does not hide private inputs. Both use the same key. Version 0.2 of Nethermind's verifier stores which one it accepts, which we report as **claimed**. Without that we report unknown.

## The rest

| Check  | Method                                                                                                                                            |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| VKS001 | Decode every point, check the curve equation and subgroup, and count `ic`                                                                         |
| VKS005 | Rebuild from the published files and compare keys                                                                                                 |
| VKS008 | Compare repeated observations                                                                                                                     |
| VKS010 | Read SEP-55 and SEP-58 metadata. Metadata alone is claimed                                                                                        |
| VKS012 | A verifying function takes a key, and the contract has no storage to check it against. Whether that matters depends on the contract that calls it |
