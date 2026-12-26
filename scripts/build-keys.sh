#!/usr/bin/env bash
# Rebuilds fixtures/keys with circom and snarkjs. Contributions are random, so the results differ each time.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
circom=${CIRCOM:-$root/.tools/bin/circom}
export NO_COLOR=1
snark() { node "$root/.tools/snarkjs/node_modules/snarkjs/build/cli.cjs" "$@" >/dev/null; }
rand() { head -c 32 /dev/urandom | xxd -p -c 64; }
out=$root/fixtures/keys
one() {
  local curve=$1 prime=$2 ptau=$3 d=$out/$1
  mkdir -p "$d"
  "$circom" "$root/fixtures/circuits/multiplier.circom" --r1cs --wasm -p "$prime" -o "$d" >/dev/null
  "$circom" "$root/fixtures/circuits/other.circom" --r1cs -p "$prime" -o "$d" >/dev/null
  cp "$ptau" "$d/setup.ptau"
  snark groth16 setup "$d/multiplier.r1cs" "$ptau" "$d/c0.zkey"
  snark zkey contribute "$d/c0.zkey" "$d/c1.zkey" --name=first -e="$(rand)"
  snark zkey contribute "$d/c1.zkey" "$d/c2.zkey" --name=second -e="$(rand)"
  snark zkey beacon "$d/c2.zkey" "$d/c3.zkey" "$(rand)" 10 --name=beacon
  # snarkjs refuses to export c0, because its gamma and delta are equal. export-fixture-keys.mjs reads it instead.
  for n in 1 3; do snark zkey export verificationkey "$d/c$n.zkey" "$d/c$n.vk.json"; done
  echo '{"a":"3","b":"11"}' >"$d/input.json"
  snark wtns calculate "$d/multiplier_js/multiplier.wasm" "$d/input.json" "$d/w.wtns"
  snark groth16 prove "$d/c1.zkey" "$d/w.wtns" "$d/c1.proof.json" "$d/c1.public.json"
  rm -rf "$d/multiplier_js" "$d/w.wtns" "$d/input.json"
}
one bn254 bn128 "$root/.cache/ptau/bn08.ptau" &
one bls12-381 bls12381 "$root/.cache/ptau/bls08.ptau" &
wait
node "$root/scripts/export-fixture-keys.mjs"
