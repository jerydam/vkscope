# Fixtures

| Path | What it is | Rebuild |
| --- | --- | --- |
| `circuits/` | Two small Circom circuits, ours, MIT | |
| `keys/<curve>/c0…c3.zkey` | Proving keys for `multiplier.circom` with no contribution, one, two, and two plus a beacon | `scripts/build-keys.sh` |
| `keys/<curve>/c1.proof.*` | An honest proof that 3 × 11 = 33 | same |
| `contracts/` | Our test contracts, MIT. Never deploy them | |
| `wasm/` | Those contracts, compiled | `scripts/build-fixtures.sh` |
| `ultrahonk/*.vk` | Keys from Nethermind's rs-soroban-ultrahonk test circuits | |
| `third-party/ultrahonk.wasm` | Nethermind's rs-soroban-ultrahonk, unmodified source | see below |
| `third-party/risc0.wasm` | Nethermind's stellar-risc0-verifier Groth16 verifier. Source unmodified, but `ethnum` was updated from 1.5.2 to 1.5.3 to compile on current Rust | see below |

`c0.zkey` has no phase 2 contribution on purpose. It exists to test VKS002 against our own contract.

`keys/<curve>/setup.ptau` is the smallest file of a public Powers of Tau ceremony. `docs/SOURCES.md` has the sources.

The third-party sources, commits and licences are in `docs/LICENSING.md`.
