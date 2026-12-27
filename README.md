# vkscope

A contract that checks zero-knowledge proofs trusts one thing: its **verifying key**. If the key came from a different circuit, or its setup was skipped, the contract can accept false proofs. Nobody can see that by looking at the contract.

vkscope finds every such contract on Stellar and shows what can be proven about it:

- its verifying key, and whether it is well formed
- whether a published circuit produces that key
- what is known about the setup
- whether the key or code can be changed
- whether anything changed since we first looked

Every statement is **proven** (with steps to repeat it), **claimed** or **unknown** (with the reason). There is no score, and we never call a contract safe.

On 26 December 2026 we found **29 live ZK verifiers on mainnet**, and read a key from 21 of them. See the [census](docs/CENSUS.md).

## Quick start

You need Node 24 or newer and pnpm.

```bash
pnpm install && pnpm local
```

This starts a database, the website at <http://localhost:3000>, the indexer and the build worker, with the mainnet census loaded. Sign-in emails are written to `.local/mail`. You need no accounts or keys.

Look at one contract from the command line:

```bash
node packages/cli/dist/main.js inspect CBYK5HUBYYZ4X7ZK2DPDS3Y7VK2WD7QXM4V7UUJMSHFMFMRFBP7RW6RJ
```

Rebuilding circuits needs Linux on x86-64, bubblewrap and the pinned compilers:

```bash
scripts/install-tools.sh
```

```bash
node packages/cli/dist/main.js verify CBYK5HUBYYZ4X7ZK2DPDS3Y7VK2WD7QXM4V7UUJMSHFMFMRFBP7RW6RJ --manifest docs/examples/loot.vkscope.json
```

Exit codes: `0` passed, `1` a proven failure, `2` the tool failed, `3` inconclusive.

## For ZK projects

1. Publish a [`vkscope.json`](docs/MANIFEST.md) that names your circuit, compiler and setup files.
2. Submit it on the website, so anyone can see that your key matches.
3. Add the [GitHub Action](packages/action/README.md), so a circuit change that breaks the match fails your build.

## Limits

- A matching key does not mean the circuit is free of bugs.
- An unknown is not a failure, and a missing match is not evidence of wrongdoing.
- A contract that does its own pairing arithmetic, without Stellar's built-in functions, is not found.
- We know a few public setup ceremonies. Keys from others show as unknown.
- We rebuild with circom 2.2.3, or nargo 1.1.0 with bb 6.1.0. RISC Zero guest programs are not rebuilt.

## Documents

|                                    |                                        |
| ---------------------------------- | -------------------------------------- |
| [Checks](docs/CHECKS.md)           | What each check proves, with the maths |
| [Key hash](docs/VK-HASH.md)        | Exact format and test vectors          |
| [Manifest](docs/MANIFEST.md)       | How to describe a circuit              |
| [Setup](docs/SETUP.md)             | How to deploy, with costs              |
| [Security](SECURITY.md)            | Disclosure policy                      |
| [Sources](docs/SOURCES.md)         | Where each fact comes from             |
| [Public good](docs/PUBLIC-GOOD.md) | Why this should exist                  |

## Neighbours

- [soroindex](https://github.com/privyy-bit/soroindex) published a list of mainnet Wasm hashes that we checked our coverage against.
- [Pyre](https://github.com/subheeksh5599/pyre) designs a registry of Stellar verifiers.
- [Soroban ZK Sentinel](https://github.com/integral-830/soroban-zk-sentinel) looks for problems in ZK contracts.
- [rs-soroban-ultrahonk](https://github.com/NethermindEth/rs-soroban-ultrahonk) and [stellar-risc0-verifier](https://github.com/NethermindEth/stellar-risc0-verifier) by Nethermind are widely used verifiers, and two of our fixtures.

vkscope is independent. The Stellar Development Foundation has not endorsed it.

## Licence

[MIT](LICENSE). snarkjs and circom are GPL-3.0 and run only as [separate programs](docs/LICENSING.md).
