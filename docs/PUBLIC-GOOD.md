# The case for a public good

## The need

Stellar added the functions that make ZK proofs practical in protocols 22, 25 and 26. Contracts now use them, but a user cannot see which circuit a contract trusts or whether its setup was finished. Checking by hand takes a specialist hours for each contract.

## What exists now

All of it is MIT licensed, and the data is open.

|                                                       | Measured on 26 December 2026 |
| ----------------------------------------------------- | ---------------------------: |
| Mainnet contracts read                                |                      181,582 |
| Live mainnet ZK verifiers found                       |                           29 |
| Of those, with a readable key                         |                           21 |
| Testnet contracts read                                |                    1,024,005 |
| Live testnet ZK verifiers found                       |                          962 |
| Live mainnet verifiers matched to a published circuit |     2, both from one project |

The last number is small because few projects publish what a rebuild needs. The manifest, the submission form and the GitHub Action exist to raise it.

## Who it helps

- **Users and wallets** see what is known before they trust a contract.
- **Projects** can show that their deployed key matches their source.
- **Auditors and researchers** get keys, history and a repeatable method.

## Why it should stay free

A paid checker would have a reason to please the projects it checks. This one has no score to sell. It has no token, no advertising and no tracking. The census reads public files and can be repeated by anyone.

## Use so far

It has not been launched, so there is no use to report.

|                           |                        |
| ------------------------- | ---------------------- |
| Public website            | _fill in after launch_ |
| Visitors in a month       | _fill in after launch_ |
| Projects with a manifest  | _fill in after launch_ |
| Projects using the Action | _fill in after launch_ |
| Letters of support        | _fill in_              |
| Maintainers               | _fill in_              |

## Running cost

About $6 a month without circuit builds. See [SETUP.md](SETUP.md).
