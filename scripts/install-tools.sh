#!/usr/bin/env bash
# Installs the pinned circuit tools for `vkscope verify` into .tools, or the folder given as the first argument.
# Every file is checked against the hash the program expects. Linux x86-64 only.
set -euo pipefail
cd "$(dirname "$0")/.."
out=${1:-.tools}
mkdir -p "$out"/{bin,noir,bb,snarkjs,crs/.bb-crs}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
get() { # url, file, sha256
  curl -fsSL --retry 3 --proto '=https' -o "$2" "$1"
  echo "$3  $2" | sha256sum --check --quiet
}
get https://github.com/iden3/circom/releases/download/v2.2.3/circom-linux-amd64 "$out/bin/circom" \
  85342c7ff332d948df7c0c50ecf201e6129349aef550ce873f3c811b79fe53a3
curl -fsSL --retry 3 --proto '=https' https://github.com/noir-lang/noir/releases/download/v1.1.0/noir-x86_64-unknown-linux-gnu.tar.gz | tar -xz -C "$tmp"
find "$tmp" -name nargo -type f -exec mv {} "$out/noir/nargo" \;
echo "573511c0f18f6eb08f47800fedba075dc4c282b2f96a5bc55bae55f6399063a4  $out/noir/nargo" | sha256sum --check --quiet
curl -fsSL --retry 3 --proto '=https' https://github.com/AztecProtocol/aztec-packages/releases/download/v6.1.0/barretenberg-amd64-linux.tar.gz | tar -xz -C "$tmp"
find "$tmp" -name bb -type f -exec mv {} "$out/bb/bb" \;
echo "8126db555c9989aae4374f9a661284894dc044fe6f37058b02922c7fcd1d1a74  $out/bb/bb" | sha256sum --check --quiet
chmod +x "$out/bin/circom" "$out/noir/nargo" "$out/bb/bb"
# Barretenberg's setup points: the first 2^17 of the Aztec ceremony, 64 bytes each.
curl -fsSL --retry 3 -r 0-8388607 -o "$out/crs/.bb-crs/bn254_g1.dat" https://crs.aztec-labs.com/g1.dat
echo "3718ffbed583d8a279ccb2545196d5618e3fd97512b65aa051d2ebd0f57fb999  $out/crs/.bb-crs/bn254_g1.dat" | sha256sum --check --quiet
# snarkjs and circomlib are GPL-3.0. They are installed here to run as separate programs, never as dependencies.
cp docker/snarkjs/package.json docker/snarkjs/package-lock.json "$out/snarkjs/"
npm ci --prefix "$out/snarkjs" --ignore-scripts --no-audit --no-fund >/dev/null
echo "a8a7e27300dd902ddf415f02698711846a2b13dcbe4f712220fe124a6a95fe24  $out/snarkjs/node_modules/snarkjs/build/cli.cjs" | sha256sum --check --quiet
echo "Installed to $out"
