# The `vkscope.json` manifest

A manifest says which published circuit produced the key in a deployed contract. With it, anyone can rebuild the key and compare.

```bash
vkscope init <contract-id> --network mainnet
```

```bash
vkscope validate
```

```bash
vkscope verify <contract-id> --manifest vkscope.json
```

[`vkscope.schema.json`](vkscope.schema.json) defines every field. [`examples/loot.vkscope.json`](examples/loot.vkscope.json) is a real one.

## What you need to publish

| System    | Needed for a match                                             | Tools we have                                |
| --------- | -------------------------------------------------------------- | -------------------------------------------- |
| Groth16   | Circom source, the final `.zkey`, and the `.ptau` it used      | circom 2.2.3, circomlib 2.0.5, snarkjs 0.8.1 |
| UltraHonk | Noir source                                                    | nargo 1.1.0, bb 6.1.0                        |
| RISC Zero | Image ID. We do not rebuild guests, so the match stays unknown |                                              |

`repository` must be on GitHub and `commit` must be a full hash. Give the SHA-256 of each setup file. If a contract holds several keys, name one with `keyHash`.

## How a build runs

1. We download the source and setup files, only from a [fixed list of hosts](../packages/rebuild/src/fetch.ts), and check the hashes.
2. Each tool then runs in a sandbox with no network, no secrets and limits on time, memory, files and processes.
3. We never run your scripts, package installs or build hooks. Circom libraries come from our list. Noir dependencies must be inside the repository.

## A build that does not match

The usual causes are a different compiler version, optimisation level or commit. Circom's default changed from `O2` to `O1` in 2.2.0, so set `optimization` if you used another. A mismatch is not evidence of wrongdoing.

Barretenberg here has setup points for circuits of up to 2^17 gates. Larger ones are reported as unknown.

## A real example

We verified two live mainnet contracts of [LOOT](https://github.com/Klorenn/LOOT/tree/a58123874f907b64f2510a7ce33c5b182c2fb918) on 26 December 2026. We compiled `chest.circom`, snarkjs accepted the published proving key and transcript against the public Hermez file, and the key inside equals the deployed one.

| Contract                                                   | Key hash            | Transcript shows             |
| ---------------------------------------------------------- | ------------------- | ---------------------------- |
| `CBYK5HUBYYZ4X7ZK2DPDS3Y7VK2WD7QXM4V7UUJMSHFMFMRFBP7RW6RJ` | `cae29e23988ff74f…` | 4 contributions and a beacon |
| `CALYISOENO2N4575DWF2K2PHB5UAEHCWI5ZJCZXYNHC4OXYHJWVBGZKY` | `14ec5104ad9efb4a…` | 1 contribution and a beacon  |

This does not mean the circuit is free of bugs. LOOT did not ask for this check and has not endorsed it.
