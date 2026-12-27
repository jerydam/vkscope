#!/usr/bin/env bash
# Forges proofs against our own test contract, on both curves. Runs only on this machine.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
if [ -d "$root/.tools/cargo" ]; then
  export RUSTUP_HOME=$root/.tools/rustup CARGO_HOME=$root/.tools/cargo PATH=$root/.tools/cargo/bin:$PATH
fi
cd "$root/fixtures/contracts"
for features in argument argument,bls; do
  log=$(cargo test --locked -p fixture-groth16 --features "$features" 2>&1) || { echo "$log"; exit 1; }
  # Without the right feature cargo runs nothing and still succeeds.
  grep -q "test result: ok. 3 passed" <<<"$log" || { echo "$log"; echo "expected 3 tests"; exit 1; }
  echo "$features: 3 passed"
done
