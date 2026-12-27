export interface Filters {
  network: string;
  kind: string;
  curve: string;
  archival: string;
  key: string;
  q: string;
}
export const FILTER_VALUES = {
  network: ['mainnet', 'testnet'],
  kind: [
    'zk',
    'groth16-verifier',
    'ultrahonk-verifier',
    'risc0-verifier',
    'verifier-caller',
    'other-pairing',
    'unclassified',
    'all',
  ],
  curve: ['', 'bn254', 'bls12-381'],
  archival: ['live', 'archived', 'all'],
  key: ['', 'yes', 'no'],
};
/** Unknown values fall back to the first choice, so a bad link still shows a list. */
export function readFilters(get: (name: string) => string | null | undefined): Filters {
  const one = (name: keyof typeof FILTER_VALUES) => {
    const v = get(name) ?? '';
    return FILTER_VALUES[name].includes(v) ? v : FILTER_VALUES[name][0]!;
  };
  return {
    network: one('network'),
    kind: one('kind'),
    curve: one('curve'),
    archival: one('archival'),
    key: one('key'),
    q: (get('q') ?? '').slice(0, 100),
  };
}
