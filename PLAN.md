# Plan

vkscope finds the contracts on Stellar that verify zero-knowledge proofs and shows what can and cannot be proven about each one. Every statement is **proven** (recomputed from public data, with steps to repeat it), **claimed** (the project says so, unchecked) or **unknown** (with the reason). There is no score, and nothing is ever called safe.

## Corrections to the brief

These come from primary sources. Links, commits and dates are in [docs/SOURCES.md](docs/SOURCES.md).

| Brief                                                                                       | What the source says                                                                                                                                                           | Effect                                                                                                                    |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| The UltraHonk verifier accepts non-ZK proofs only                                           | True for 0.1. Version 0.2 (Noir 1.0.0, bb 6.1.0, protocol 30) supports both. The flavour is fixed per deployment, and both flavours share one verifying key                    | VKS011 reads the stored flavour. The key alone can never settle it                                                        |
| `l.6` is the upgrade function                                                               | Also `l.j`, `update_current_contract_executable_ref` (CAP-85, protocol 28). With a CAP-85 reference, the _owner_ contract can change the code even if this one imports neither | VKS007 checks all three routes                                                                                            |
| VKS002: `delta` equals `gamma`, **or** `delta` is the G2 generator, so proofs can be forged | Our forgery needs `delta = k·gamma` with `k` known. If `delta` is the generator but `gamma` is not, the same attack does not follow                                            | Two outcomes. Only `delta = k·gamma` is reported as forgeable. The other is reported as "no phase 2 contribution visible" |
| 3,083 of 5,261 Wasm hashes are archived, so unreadable                                      | RPC does not return them, but the history archive's hot archive bucket list keeps evicted entries                                                                              | The census reads the archive, not RPC. Coverage is measured, not assumed                                                  |
| History needs Hubble or the data lake                                                       | Current state needs neither: a history archive checkpoint is free and complete. Past changes still need the data lake (public S3 bucket, no account) or Hubble (billed)        | The census uses the archive. Tracking uses RPC, with the data lake for backfill                                           |
| Pyre may have a live registry                                                               | Design stage at the commit checked. No registry or checker is deployed                                                                                                         | An evidence-source interface exists; no Pyre data is shown                                                                |

No project found does everything described here, so the build goes ahead.

## Architecture

```
history archive ─┐
Stellar RPC ─────┼─> packages/stellar ─> packages/core ─> CLI, Action
data lake ───────┘      (clients)       (pure, no I/O)  └> indexer ─> Postgres ─> web, API, badge
                                                            verifier (isolated rebuilds) ─┘
```

- `core` is pure: bytes in, evidence out. No network, clock or environment access, so results can be repeated.
- Contract Wasm is parsed and never executed.
- GPL tools (snarkjs, circom) run as separate programs in the verifier container only.
- Critical mainnet findings go to a private table with no public read policy. Public output says "under review".

## Phases

1. Core and `inspect`
2. Census
3. Circuit matching and sandbox
4. Website and API
5. Change tracking, accounts, alerts
6. Action, badge, schema
7. Hardening and release docs

Each phase ends with all checks run and a local commit.

## Changed while building

- Applications are mapped to verifiers from transaction footprints in the public ledger files. A footprint lists every contract a transaction loaded.
- New contracts are found by a full daily census, which is simpler than following every ledger and cannot drift.
- The website keeps its own session cookie after Supabase confirms the email, so it needs no Supabase client.
- Only circuits that match change a contract's report, because anyone can submit one.
