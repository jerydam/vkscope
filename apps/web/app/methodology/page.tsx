import type { Metadata } from 'next';
import { CHECKS } from '@vkscope/core';

export const metadata: Metadata = { title: 'Methodology' };

const HOW: Record<keyof typeof CHECKS, string> = {
  VKS001: 'We decode every point and check that it is on the curve and in the right subgroup.',
  VKS002:
    'We compare delta with gamma and the curve’s generator. If delta is a known multiple of gamma, anyone can forge proofs.',
  VKS003: 'We compare alpha and beta with the first powers in public Powers of Tau files.',
  VKS004:
    'snarkjs checks the published .zkey against the circuit and the Powers of Tau file. We report the number of contributions it lists, which does not show who made them.',
  VKS005: 'We rebuild the published circuit and compare the key hashes.',
  VKS006: 'We look at where the key is stored and which functions can write to storage.',
  VKS007: 'A contract can only change its code through two host functions. We check if the code can reach them.',
  VKS008: 'We compare each reading with the last. We give ledger ranges, because we do not read every ledger.',
  VKS009: 'We look for ic points at infinity, which make a public input count for nothing.',
  VKS010: 'We read the source named in the metadata. We do not rebuild contracts, so this is a claim.',
  VKS011: 'We read the variant from the contract’s settings. The key itself does not show it.',
  VKS012:
    'We check if a verifying function takes the key as an argument. If so, anyone can supply their own unless the caller fixes it.',
};

export default function Methodology() {
  return (
    <>
      <h1>Methodology</h1>
      <h2>Finding verifiers</h2>
      <p>Once a day we read the full ledger state of each network from the public history archives. We parse the code of every contract and look at the host functions it imports, its interface and its data. We never run it.</p>
      <p>Pairing functions are also used for BLS signatures and randomness, so an import alone does not make a contract a ZK verifier. Each result lists its reasons and a confidence level.</p>
      <h2>Checks</h2>
      <dl>
        {(Object.keys(CHECKS) as (keyof typeof CHECKS)[]).map((id) => (
          <div key={id}>
            <dt><strong>{CHECKS[id]}</strong> <span className="soft mono">{id}</span></dt>
            <dd>{HOW[id]}</dd>
          </div>
        ))}
      </dl>
      <h2 id="circuits">Rebuilding circuits</h2>
      <p>Submitted code is not trusted. We download it from a fixed list of hosts, check the hashes, and build it in a sandbox with no network, no secrets and strict limits. Compilers come from our own pinned list. We never run a repository’s scripts or package installs.</p>
      <p>Anyone can submit a circuit for any contract. A match is a mathematical fact, whoever sent it. A circuit that does not match is only listed, and does not change the contract’s report.</p>
      <h2>Watching for changes</h2>
      <p>Our indexer reads mainnet verifiers every 5 minutes and testnet ones every hour while it runs. Each contract page shows when we last read it. If a server does not answer, we record nothing. History cannot be edited.</p>
      <h2 id="review">Private review</h2>
      <p>If a check finds a problem on mainnet that could lead to theft, we do not publish it. The page says “under review” while a person checks it and contacts the project. Our disclosure policy is in SECURITY.md in the source code.</p>
    </>
  );
} // prettier-ignore
