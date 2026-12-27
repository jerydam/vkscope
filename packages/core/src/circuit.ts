import { CHECKS, type CheckResult } from './checks.js';
import type { Report } from './report.js';
import type { Manifest } from './manifest.js';
import { RISC0_KEY_HASHES } from './classify.js';

/** What a rebuild established. It never says anything about the deployed contract. */
export interface RebuildResult {
  manifest: Manifest;
  /** Key made from the published files, or null when the build did not get that far. */
  keyHash: string | null;
  /** Why there is no key, or why the key does not belong to the circuit. */
  problem: { kind: 'unknown' | 'wrong-circuit' | 'bad-transcript'; reason: string } | null;
  /** Phase 2 contributions in the transcript, once snarkjs accepted it. */
  contributions: { name: string; beacon: boolean }[] | null;
  /** Set when the key belongs to the circuit but its transcript could not be tied to it. Says why. */
  transcriptProblem?: string;
  /** Name of the public phase 1 file with the same hash as the given .ptau. */
  ptauName: string | null;
  /** True when the source came from the repository, false for a local folder. */
  fromRepository: boolean;
  versions: Record<string, string>;
  steps: { name: string; command: string; code: number | null; log: string }[];
}

const plural = (n: number, s: string) => `${n} ${s}${n === 1 ? '' : 's'}`;

/** Puts the result of a rebuild into a report, replacing VKS005 and, for Groth16, VKS004. */
export function applyRebuild(report: Report, r: RebuildResult): Report {
  const m = r.manifest;
  const reproduce = `vkscope verify ${m.contract} --manifest vkscope.json`;
  const candidates = report.keys.filter((k) => !m.keyHash || k.hash === m.keyHash);
  const source = r.fromRepository
    ? `${m.repository} at ${m.commit}`
    : `a local folder, not checked against ${m.repository}`;
  const evidence = [
    { label: 'Source', value: source },
    { label: 'Circuit', value: m.circuit },
    { label: 'Versions', value: Object.entries(r.versions).map(([k, v]) => `${k} ${v}`).join(', ') }, // prettier-ignore
    ...(r.keyHash ? [{ label: 'Rebuilt key hash', value: r.keyHash }] : []),
  ];
  const result = (c: Omit<CheckResult, 'title' | 'reproduce' | 'evidence'> & { evidence?: CheckResult['evidence'] }) =>
    ({ evidence, ...c, title: CHECKS[c.id], reproduce }) satisfies CheckResult;

  const deployed = r.keyHash ? candidates.find((k) => k.hash === r.keyHash) : undefined;
  let match: CheckResult;
  if (m.system === 'risc0') {
    const official = candidates.find((k) => RISC0_KEY_HASHES[k.hash]);
    match = result({
      id: 'VKS005',
      status: 'unknown',
      finding: null,
      summary: official
        ? `The contract holds the official RISC Zero ${RISC0_KEY_HASHES[official.hash]} key. The guest program was not rebuilt, so image ID ${m.imageId} is unconfirmed.`
        : `The contract does not hold an official RISC Zero key we know, and the guest program was not rebuilt.`,
      evidence: [{ label: 'Image ID (claimed)', value: m.imageId ?? '' }],
      basis: 'All RISC Zero programs share one key. The image ID says which program ran.',
    });
  } else if (candidates.length === 0) {
    match = result({
      id: 'VKS005',
      status: 'unknown',
      finding: null,
      summary: m.keyHash
        ? 'The contract does not hold the key hash named in the manifest.'
        : 'We could not read a key from the contract, so there is nothing to compare with.',
      basis: 'A rebuilt key can only be compared with one read from the contract.',
    });
  } else if (r.problem?.kind === 'wrong-circuit') {
    match = result({
      id: 'VKS005',
      status: 'proven',
      finding: 'mismatch',
      summary: `The published circuit does not belong to the published proving key. ${r.problem.reason}`,
      basis: 'We compiled the circuit and snarkjs compared it with the proving key and the `.ptau` file.',
    });
  } else if (!r.keyHash || r.problem) {
    match = result({
      id: 'VKS005',
      status: 'unknown',
      finding: null,
      summary: r.problem?.reason ?? 'The rebuild did not finish.',
      basis: 'No conclusion is drawn from a rebuild that did not complete.',
    });
  } else if (deployed) {
    match = result({
      id: 'VKS005',
      status: 'proven',
      finding: 'expected',
      keyHash: deployed.hash,
      summary: 'The published circuit gives exactly the key in the contract.',
      basis: r.transcriptProblem
        ? 'We compiled the circuit and made a fresh proving key. The published one has the same circuit data, pairings confirm the parts that contributions change, and the key inside equals the deployed one.'
        : m.system === 'groth16'
          ? 'We compiled the circuit. snarkjs confirmed that the proving key belongs to it, and the key inside equals the deployed one.'
          : 'We compiled the circuit, derived its key, and compared it byte for byte with the deployed one.',
    });
  } else {
    match = result({
      id: 'VKS005',
      status: 'proven',
      finding: 'mismatch',
      summary:
        'The published circuit gives a different key from the one in the contract. The commit, compiler version or proving key may be out of date.',
      basis: 'We rebuilt the key from the published files and compared the two.',
      evidence: [...evidence, ...candidates.map((k) => ({ label: 'Deployed key hash', value: k.hash }))],
    });
  }

  const replaced = [match];
  if (m.system === 'groth16') {
    if (r.contributions) {
      const people = r.contributions.filter((c) => !c.beacon).length;
      const beacon = r.contributions.length > people ? ' and a final beacon' : '';
      const about = deployed ? '' : ' This proving key is not for the key in the contract.';
      replaced.push(
        result({
          id: 'VKS004',
          status: 'proven',
          finding: people === 0 ? (deployed ? 'critical' : 'notice') : people === 1 ? 'notice' : 'expected',
          ...(deployed ? { keyHash: deployed.hash } : {}),
          summary:
            people === 0
              ? `The transcript has no contributions${beacon ? ' except a public beacon' : ''}, so nobody added a secret.${about}`
              : `The transcript shows ${plural(people, 'contribution')}${beacon}. It cannot show that contributors were different people, or that they deleted their secrets.${about}`,
          evidence: [
            ...r.contributions.map((c, i) => ({ label: `Contribution ${i + 1}`, value: `${c.name || '(no name)'}${c.beacon ? ' (beacon)' : ''}` })), // prettier-ignore
            {
              label: 'Phase 1 file',
              value: r.ptauName ? `${r.ptauName}, a public ceremony file (hash matches)` : 'not a public file we know',
            },
          ],
          basis: 'snarkjs checked the transcript in the `.zkey` against the compiled circuit and the `.ptau` file.',
        }),
      );
    } else if (r.transcriptProblem) {
      replaced.push(
        result({
          id: 'VKS004',
          status: 'unknown',
          finding: null,
          ...(deployed ? { keyHash: deployed.hash } : {}),
          summary: r.transcriptProblem,
          basis: 'We draw no conclusion about contributions from a transcript we cannot tie to the circuit.',
        }),
      );
    } else if (r.problem?.kind === 'bad-transcript') {
      replaced.push(
        result({
          id: 'VKS004',
          status: 'proven',
          finding: 'mismatch',
          summary: `The phase 2 transcript is not valid. ${r.problem.reason}`,
          basis: 'snarkjs rejected the transcript in the published `.zkey`.',
        }),
      );
    }
  }
  const ids = new Set(replaced.map((c) => c.id));
  const kept = report.checks.filter((c) => !ids.has(c.id) || (c.id === 'VKS004' && c.keyHash !== deployed?.hash));
  return { ...report, checks: [...kept, ...replaced].sort((a, b) => a.id.localeCompare(b.id)) };
}
