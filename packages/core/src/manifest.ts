import { Ajv2020 } from 'ajv/dist/2020.js';

/** JSON Schema of `vkscope.json`. `docs/vkscope.schema.json` is generated from this. */
const file = {
  type: 'object',
  additionalProperties: false,
  required: ['url', 'sha256'],
  properties: {
    url: { type: 'string', pattern: '^https://', maxLength: 2000 },
    sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
  },
} as const;
const path = {
  type: 'string',
  maxLength: 300,
  // Relative, with no empty, hidden or parent segments, and nothing a tool could read as an option.
  pattern: '^(?!-)[A-Za-z0-9_@-][A-Za-z0-9_.@-]*(/[A-Za-z0-9_@-][A-Za-z0-9_.@-]*)*$',
} as const;

export const MANIFEST_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  title: 'vkscope manifest',
  description: 'Says which circuit, compiler and setup files produced the key of a deployed verifier.',
  type: 'object',
  additionalProperties: false,
  required: ['version', 'contract', 'network', 'repository', 'commit', 'system', 'circuit', 'compiler'],
  properties: {
    $schema: { type: 'string' },
    version: { const: 1 },
    contract: { type: 'string', pattern: '^C[A-Z2-7]{55}$', description: 'Contract ID of the verifier.' },
    network: { enum: ['mainnet', 'testnet'] },
    keyHash: {
      type: 'string',
      pattern: '^[0-9a-f]{64}$',
      description: 'Which key this circuit belongs to, when the contract holds several. See docs/VK-HASH.md.',
    },
    repository: { type: 'string', pattern: '^https://github\\.com/[A-Za-z0-9-]+/[A-Za-z0-9._-]+$' },
    commit: { type: 'string', pattern: '^[0-9a-f]{40}$', description: 'Full commit hash.' },
    system: { enum: ['groth16', 'ultrahonk', 'risc0'] },
    curve: { enum: ['bn254', 'bls12-381'], default: 'bn254' },
    circuit: {
      ...path,
      description: 'Circom: the main .circom file. Noir: the folder with Nargo.toml. RISC Zero: the guest folder.',
    },
    compiler: {
      type: 'object',
      additionalProperties: false,
      required: ['name', 'version'],
      properties: {
        name: { enum: ['circom', 'nargo', 'risc0'] },
        version: { type: 'string', pattern: '^[0-9]+\\.[0-9]+\\.[0-9]+(-[a-z0-9.]+)?$' },
        optimization: { enum: ['O0', 'O1', 'O2'], description: 'Circom only. Leave out to use its default.' },
        backend: {
          type: 'string',
          pattern: '^[0-9]+\\.[0-9]+\\.[0-9]+(-[a-z0-9.]+)?$',
          description: 'Noir only: the Barretenberg (bb) version.',
        },
      },
    },
    libraries: {
      type: 'array',
      maxItems: 4,
      description: 'Circom libraries to supply. Package installs are never run.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'version'],
        properties: { name: { enum: ['circomlib'] }, version: { type: 'string', maxLength: 20 } },
      },
    },
    provingKey: { ...file, description: 'The final .zkey (Groth16).' },
    ptau: { ...file, description: 'The phase 2 ready .ptau the setup used (Groth16).' },
    transcript: { type: 'string', pattern: '^https://', maxLength: 2000, description: 'Page about the ceremony.' },
    imageId: { type: 'string', pattern: '^[0-9a-f]{64}$', description: 'RISC Zero image ID.' },
  },
  allOf: [
    {
      if: { properties: { system: { const: 'groth16' } } },
      then: { properties: { compiler: { properties: { name: { const: 'circom' } } } } },
    },
    {
      if: { properties: { system: { const: 'ultrahonk' } } },
      then: {
        properties: {
          curve: { const: 'bn254' },
          compiler: { properties: { name: { const: 'nargo' } }, required: ['backend'] },
        },
      },
    },
    {
      if: { properties: { system: { const: 'risc0' } } },
      then: {
        required: ['imageId'],
        properties: { curve: { const: 'bn254' }, compiler: { properties: { name: { const: 'risc0' } } } },
      },
    },
  ],
};

export interface FileRef {
  url: string;
  sha256: string;
}
export interface Manifest {
  version: 1;
  contract: string;
  network: 'mainnet' | 'testnet';
  keyHash?: string;
  repository: string;
  commit: string;
  system: 'groth16' | 'ultrahonk' | 'risc0';
  curve: 'bn254' | 'bls12-381';
  circuit: string;
  compiler: {
    name: 'circom' | 'nargo' | 'risc0';
    version: string;
    optimization?: 'O0' | 'O1' | 'O2';
    backend?: string;
  };
  libraries?: { name: 'circomlib'; version: string }[];
  provingKey?: FileRef;
  ptau?: FileRef;
  transcript?: string;
  imageId?: string;
}

const validate = new Ajv2020({ allErrors: true, useDefaults: true, strict: false }).compile<Manifest>(MANIFEST_SCHEMA);

/** Checks a manifest. Errors name the field and what is wrong with it. */
export function parseManifest(value: unknown): { ok: true; manifest: Manifest } | { ok: false; errors: string[] } {
  // Defaults are written into the value, so work on a copy.
  const copy: unknown = value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  if (validate(copy)) return { ok: true, manifest: copy };
  const errors = (validate.errors ?? [])
    .filter((e) => e.keyword !== 'if')
    .map((e) => {
      const at = e.instancePath.slice(1).replaceAll('/', '.') || 'manifest';
      if (e.keyword === 'additionalProperties') return `${at}: unknown field ${String(e.params['additionalProperty'])}`;
      if (e.keyword === 'enum') return `${at}: must be one of ${(e.params['allowedValues'] as string[]).join(', ')}`;
      if (e.keyword === 'const') return `${at}: must be ${String(e.params['allowedValue'])}`;
      if (e.keyword === 'pattern') return `${at}: has the wrong form`;
      return `${at}: ${e.message ?? 'is not valid'}`;
    });
  return { ok: false, errors: [...new Set(errors)] };
}
