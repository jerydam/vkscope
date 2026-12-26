# Licensing

This project is MIT ([`LICENSE`](../LICENSE)).

## GPL-3.0 tools stay outside our code

snarkjs, circomlib, ffjavascript and r1csfile are GPL-3.0. No package here imports or bundles them, and ESLint fails if one does. We run them as unmodified separate programs:

- `scripts/build-keys.sh` uses the snarkjs command to make test keys.
- The circuit rebuild container runs the snarkjs and circom commands.

Our `.zkey`, `.ptau` and `.r1cs` readers are our own code, written from the published file layouts.

| Tool                | Version | Licence           | How we use it    |
| ------------------- | ------- | ----------------- | ---------------- |
| snarkjs             | 0.8.1   | GPL-3.0           | Separate program |
| circom              | 2.2.3   | GPL-3.0           | Separate program |
| Noir (`nargo`)      | 1.1.0   | MIT or Apache-2.0 | Separate program |
| Barretenberg (`bb`) | 6.1.0   | Apache-2.0        | Separate program |

Anyone who distributes the container image distributes those programs too, and must follow their licences, including the GPL's rules on source code. The versions are the official releases, so the source is at each project's release tag.

A circuit that a user submits keeps its own licence. We do not redistribute it.

## Third-party files in `fixtures/`

| File                                           | Source                                                                                                                                                             | Licence                                                                                    |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| `third-party/ultrahonk.wasm`, `ultrahonk/*.vk` | [NethermindEth/rs-soroban-ultrahonk](https://github.com/NethermindEth/rs-soroban-ultrahonk/tree/9985e0671b7124af559d8cb02b2b0fac47064c1e)                          | MIT or Apache-2.0                                                                          |
| `third-party/risc0.wasm`                       | [NethermindEth/stellar-risc0-verifier](https://github.com/NethermindEth/stellar-risc0-verifier/tree/e8ff6ea202db195352c0141ecc533ff649393fe4), with `ethnum` 1.5.3 | Apache-2.0, text in [`third-party/LICENSE-APACHE`](../fixtures/third-party/LICENSE-APACHE) |

## Neighbouring projects

[Soroban ZK Sentinel](https://github.com/integral-830/soroban-zk-sentinel) has no licence. We link to it and copied nothing from it.
