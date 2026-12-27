# Security and disclosure

## A problem in vkscope

Report it privately through **Security → Report a vulnerability** on this GitHub repository. Do not open a public issue. You will get an answer within 5 working days.

Most important to us: escaping the build sandbox, reading private reviews or other people's watch lists, making a badge or report claim something untrue, and reaching private servers through webhooks.

## A problem vkscope finds in someone's contract

A check can show that a deployed key lets anyone forge proofs. Publishing that at once could help a thief. So for **mainnet**:

1. The finding goes to a private table. Visitors, users and the public API cannot read it.
2. The public page says "under review" and gives no reason. Alerts and history hide the details too.
3. The maintainer gets an email that names no contract, and reads the finding on the server.
4. The maintainer checks it by hand, then contacts the project through the most private channel it offers.
5. We publish when the project has fixed the problem or moved funds, or **90 days** after first contact. If money is being stolen already, we may publish sooner to warn users. If we cannot reach anyone, we ask the Stellar Development Foundation's security team for help first.

```bash
node apps/indexer/dist/main.js reviews
```

```bash
node apps/indexer/dist/main.js reviews clear mainnet <contract-id>
```

The second command makes the result public. A new key with a serious problem in the same contract starts a new review.

Testnet findings are public, because testnet holds no real value. The command line tool shows its user everything. `vkscope census` writes serious mainnet findings to `private/`, which git ignores.

We only forge proofs against our own test contracts, on our own machines. Please do the same.

## Wrong results

If a result about your contract is wrong, use the corrections page. A person reads each report.
