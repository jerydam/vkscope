// Prints the tables used in docs/CENSUS.md from a census file: node scripts/census-stats.mjs <file>
import { readFileSync } from 'node:fs';

const c = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const ZK = ['groth16-verifier', 'ultrahonk-verifier', 'risc0-verifier'];
const rows = c.rows.filter((r) => !r.report.underReview);
const group = (list) => ({
  contracts: list.length,
  code: new Set(list.map((r) => r.report.wasmHash)).size,
  readable: list.filter((r) => r.report.keys.length > 0).length,
  keys: new Set(list.flatMap((r) => r.report.keys.map((k) => k.hash))).size,
});
console.log(`${c.network}, ledger ${c.ledger}`);
console.log(JSON.stringify(c.coverage));
console.log(`under review: ${c.rows.length - rows.length}`);
const table = {};
for (const state of ['live', 'archived']) {
  const some = rows.filter((r) => r.archival === state);
  for (const kind of [...ZK, 'verifier-caller', 'other-pairing', 'unclassified', 'none']) {
    const list = some.filter((r) => r.report.classification.kind === kind);
    if (list.length) table[`${state} ${kind}`] = group(list);
  }
  table[`${state} ZK total`] = group(some.filter((r) => ZK.includes(r.report.classification.kind)));
}
console.table(table);
const live = rows.filter((r) => r.archival === 'live' && ZK.includes(r.report.classification.kind));
const curves = {};
for (const r of live) for (const x of r.report.classification.curves) curves[x] = (curves[x] ?? 0) + 1;
console.log('live by curve', curves);
const checks = {};
for (const r of live)
  for (const x of new Map(r.report.checks.map((k) => [`${k.id} ${k.status} ${k.finding ?? ''}`, 1])).keys())
    checks[x] = (checks[x] ?? 0) + 1;
console.log('live contracts by check result', Object.fromEntries(Object.entries(checks).sort()));
const setups = {};
for (const r of live)
  for (const x of r.report.checks.filter((k) => k.id === 'VKS003' && k.status === 'proven'))
    setups[x.summary] = (setups[x.summary] ?? 0) + 1;
console.log('live keys by phase 1', setups);
