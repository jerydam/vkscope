#!/usr/bin/env bash
# Builds every fixture contract to fixtures/wasm. Needs Rust with the wasm32v1-none target and stellar-cli 30.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
if [ -d "$root/.tools/cargo" ]; then
  export RUSTUP_HOME=$root/.tools/rustup CARGO_HOME=$root/.tools/cargo PATH=$root/.tools/cargo/bin:$PATH
fi
out=$root/fixtures/wasm
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
stellar=${STELLAR:-$root/.tools/stellar/stellar}
mkdir -p "$out"
cd "$root/fixtures/contracts"
build() {
  "$stellar" contract build --package "$1" --features "$2" --out-dir "$tmp" >/dev/null 2>"$tmp/log" || { cat "$tmp/log"; exit 1; }
  mv "$tmp/${1//-/_}.wasm" "$out/$3.wasm"
}
for loc in instance registry embedded argument instance,admin; do
  build fixture-groth16 "$loc" "groth16-bn254-${loc/,/-}"
  build fixture-groth16 "$loc,bls" "groth16-bls12-381-${loc/,/-}"
done
for n in bls-signature drand poseidon token; do build fixture-negatives "$n" "$n"; done
ls -la "$out"
