# Census of ZK verifiers on Stellar

Taken on 26 December 2026 from the public history archives: mainnet ledger 66,192,575 and testnet ledger 6,446,143.

**29 live contracts on mainnet verify ZK proofs.** They run 27 different Wasm files. We could read at least one valid key from 21 of them (72%).

## Mainnet

| Type                 | Live contracts | Different code | Key readable | Different keys |
| -------------------- | -------------: | -------------: | -----------: | -------------: |
| Groth16              |             22 |             20 |           17 |             23 |
| UltraHonk            |              7 |              7 |            4 |              9 |
| RISC Zero            |              0 |              0 |            0 |              0 |
| **All ZK verifiers** |         **29** |         **27** |       **21** |         **32** |

Of the 29, 26 use BN254 and 3 use BLS12-381. A further 79 verifiers are archived, including four RISC Zero ones. Archived means the contract or its code has expired. Anyone can pay to restore it.

These are counted separately and are **not** ZK verifiers:

| Type                       | Live | Meaning                                              |
| -------------------------- | ---: | ---------------------------------------------------- |
| Other pairing use          |   24 | BLS signatures, drand and verifiable randomness      |
| Relies on another verifier |    7 | Takes a proof but has no pairing check. Inferred     |
| Unclassified               |   10 | Uses a relevant function, but we cannot say what for |

### What the checks found

- No live or archived mainnet key fails VKS002 (missing phase 2 contribution).
- Of the 23 different live Groth16 keys, 14 start from a public ceremony we know: 12 from Hermez and 2 from the PSE Perpetual Powers of Tau. For the other 9 the phase 1 source is unknown, which is not evidence of a problem.
- In 21 of 29 verifiers the code cannot be upgraded, because no upgrade function is imported.
- In 6 of 29 the key cannot be replaced. For the other 23 we say unknown: replacing it may be possible, or we could not read the key.

### Why 8 keys could not be read

| Contracts | Reason                                                                        |
| --------: | ----------------------------------------------------------------------------- |
|         3 | The compiler split the UltraHonk key across the code                          |
|         2 | The key's points are in the code, but we could not prove which point is which |
|         2 | No key has been set in the contract                                           |
|         1 | The caller passes the key in                                                  |

## Testnet

| Type                 | Live contracts | Different code | Key readable |
| -------------------- | -------------: | -------------: | -----------: |
| Groth16              |            646 |            300 |          532 |
| UltraHonk            |            306 |             63 |          287 |
| RISC Zero            |             10 |              9 |           10 |
| **All ZK verifiers** |        **962** |        **372** |      **829** |

A further 8,352 are archived. Testnet is for experiments, so many of these are copies of the same project.

## Observed calls

We scanned every mainnet ledger from 66,175,296 to 66,192,575, about one day, in the public ledger files. Six successful transactions loaded a live ZK verifier:

| Contract called                                            | Verifier used   | Transactions |
| ---------------------------------------------------------- | --------------- | -----------: |
| `CAGLU6HP…` (`create_vault`)                               | `CAOTPIHH…`     |            1 |
| `CAGLU6HP…` (`create_vault`)                               | `CBB2L6XS…`     |            1 |
| `CAOTPIHH…` (`withdraw_with_proof`)                        | called directly |            2 |
| `CBB2L6XS…` (`withdraw_with_proof`, `update_vault_policy`) | called directly |            2 |

No caller passed a key as an argument. One day is a small sample: the other 27 verifiers may be used on other days.

## Coverage

|                                | Mainnet |   Testnet |
| ------------------------------ | ------: | --------: |
| Contracts read                 | 181,582 | 1,024,005 |
| Wasm files parsed              |   6,621 |    72,412 |
| Of those, archived             |   4,368 |    56,818 |
| Wasm files we could not parse  |       0 |         0 |
| Contracts we could not analyse |       0 |         0 |

The archive holds the full ledger state, and we checked the SHA-256 of every bucket and every Wasm file. As a cross-check, all 5,261 mainnet hashes in the [soroindex](https://github.com/privyy-bit/soroindex) list are in our set.

We also read the 28 live mainnet verifiers known at the time through RPC. The code and instance keys agreed for all 28.

## Manual review

One reviewer, the AI model that wrote this tool, compared the interface, imports and metadata of all 55 live mainnet Wasm files that use a relevant function with their classification. No person has repeated the review.

- 54 were right. One Groth16 verifier had been left as unclassified, because it takes its key as five unnamed arguments. We fixed the rule and counted it above. Error rate before the fix: 1 in 55.
- No BLS signature, drand or randomness contract was listed as a ZK verifier.
- Several unclassified contracts look like parts of ZK applications, such as Merkle trees. We did not count them.

Testnet and archived contracts were classified by the same rules but not reviewed by hand.

## Limits

- A contract that does its own pairing arithmetic in Wasm, without the host functions, would be missed.
- Importing a pairing function does not prove that a contract verifies ZK proofs. Each result lists its reasons and a confidence level.
- This is one moment. A contract that was upgraded before it is recorded only with its current code.
- "Relies on another verifier" comes from the interface and stored addresses. Observed calls are listed separately.

## Repeat it

This downloads about 4.5 GB for mainnet and takes about 90 seconds after that. The archive only serves recent ledgers, so your counts will be newer.

```bash
vkscope census --network mainnet --out census
```
