# vkscope GitHub Action

Rebuilds your circuit on each change, and fails if its verifying key no longer matches. You need a [`vkscope.json`](../../docs/MANIFEST.md).

```yaml
name: Verifying key
on: [pull_request]
permissions:
  contents: read
jobs:
  key:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: jerydam/vkscope/packages/action@COMMIT
        with:
          manifest: vkscope.json
          compare: deployed
```

| Input           | Default        |                                                                                                       |
| --------------- | -------------- | ----------------------------------------------------------------------------------------------------- |
| `manifest`      | `vkscope.json` | Path of the manifest                                                                                  |
| `compare`       | `deployed`     | `deployed` reads the contract. `committed` uses `keyHash` in the manifest and works before you deploy |
| `allow-unknown` | `false`        | Pass when the result is unknown                                                                       |

The outputs are `result` (`match`, `mismatch` or `unknown`) and `key-hash`.

It is made for pull requests from forks. It needs no secrets and only read access, and builds in a sandbox with no network. Use `pull_request`, never `pull_request_target`.
