import { TOOL_NAME } from '@vkscope/core';
import { FILTER_VALUES } from './filters';

const network = { name: 'network', in: 'path', required: true, schema: { enum: ['mainnet', 'testnet'] } };
const query = (name: string, schema: object, description: string) => ({ name, in: 'query', schema, description });
const answers = (description: string, schema: object, more: Record<string, object> = {}) => ({
  200: { description, content: { 'application/json': { schema } } },
  ...more,
  429: { $ref: '#/components/responses/TooManyRequests' },
});
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const failure = {
  NotFound: { 404: { $ref: '#/components/responses/NotFound' } },
  Bad: { 400: { $ref: '#/components/responses/BadRequest' } },
};
const error = (description: string) => ({ description, content: { 'application/json': { schema: ref('Error') } } });
const string = { type: 'string' };
const integer = { type: 'integer' };

export const openApi = (site: string) => ({
  openapi: '3.1.0',
  info: {
    title: `${TOOL_NAME} API`,
    version: '1.0.0',
    description:
      'Read-only data about contracts on Stellar that verify ZK proofs. No key is needed. An unknown is not a failure, and a matching key does not mean a circuit is free of bugs.',
    license: { name: 'MIT', identifier: 'MIT' },
  },
  servers: [{ url: `${site}/api/v1` }],
  paths: {
    '/contracts': {
      get: {
        summary: 'List contracts, newest first',
        parameters: [
          ...(['network', 'kind', 'curve', 'archival', 'key'] as const).map((n) =>
            query(n, { enum: FILTER_VALUES[n].filter((v) => v), ...(FILTER_VALUES[n][0] ? { default: FILTER_VALUES[n][0] } : {}) }, `Filter by ${n === 'key' ? 'whether a key was read' : n}.`),
          ),
          query('q', { type: 'string', maxLength: 100 }, 'Part of a contract ID or repository name.'),
          query('limit', { type: 'integer', minimum: 1, maximum: 200, default: 50 }, 'Rows per page.'),
          query('cursor', string, 'The `next` value of the page before.'),
        ],
        responses: answers('One page', {
          type: 'object',
          required: ['total', 'next', 'contracts'],
          properties: { total: integer, next: { type: ['string', 'null'] }, contracts: { type: 'array', items: ref('Contract') } },
        }, failure.Bad),
      },
    },
    '/contracts/{network}/{id}': {
      get: {
        summary: 'Full report, history and observed calls',
        parameters: [network, { name: 'id', in: 'path', required: true, schema: { type: 'string', pattern: '^C[A-Z2-7]{55}$' } }],
        responses: answers('The report, or only `underReview`', { oneOf: [ref('View'), ref('UnderReview')] }, { ...failure.Bad, ...failure.NotFound }),
      },
    },
    '/keys/{hash}': {
      get: {
        summary: 'Contracts that hold a verifying key',
        parameters: [{ name: 'hash', in: 'path', required: true, schema: { type: 'string', pattern: '^[0-9a-f]{64}$' } }],
        responses: answers('Up to 200 contracts', {
          type: 'object',
          required: ['hash', 'contracts'],
          properties: { hash: string, contracts: { type: 'array', items: { type: 'object' } } },
        }, failure.Bad),
      },
    },
    '/stats': {
      get: {
        summary: 'Counts and census coverage',
        responses: answers('Counts for each network', { type: 'object', required: ['networks'], properties: { networks: { type: 'array', items: { type: 'object' } } } }),
      },
    },
  },
  components: {
    responses: { TooManyRequests: error('More than 60 requests in a minute'), NotFound: error('Not in the census'), BadRequest: error('A value has the wrong form') },
    schemas: {
      Error: { type: 'object', required: ['error'], properties: { error: { type: 'object', properties: { status: integer, message: string } } } },
      Contract: {
        type: 'object',
        required: ['network', 'id', 'kind', 'confidence', 'archival', 'wasmHash', 'keyCount', 'underReview', 'lastModifiedLedger', 'checkedLedger', 'checkedAt'],
        properties: {
          network: string, id: string, kind: string, confidence: { enum: ['high', 'medium', 'low'] }, archival: { enum: ['live', 'archived'] },
          wasmHash: string, curves: { type: ['array', 'null'], items: string }, keyCount: integer, sourceRepo: { type: ['string', 'null'], description: 'Claimed by the contract.' },
          underReview: { type: 'boolean' }, lastModifiedLedger: integer, checkedLedger: integer, checkedAt: { type: 'string', format: 'date-time' },
        },
      },
      Check: {
        type: 'object',
        required: ['id', 'title', 'status', 'finding', 'summary', 'evidence', 'basis', 'reproduce'],
        properties: {
          id: string, title: string, status: { enum: ['proven', 'claimed', 'unknown', 'not-applicable'] },
          finding: { enum: ['expected', 'notice', 'mismatch', 'critical', null] }, summary: string, keyHash: string,
          evidence: { type: 'array', items: { type: 'object', properties: { label: string, value: string } } }, basis: string, reproduce: string,
        },
      },
      View: {
        type: 'object',
        required: ['report', 'archival', 'checkedAt', 'events', 'calls'],
        properties: {
          report: { type: 'object', required: ['checks', 'keys', 'classification'], properties: { checks: { type: 'array', items: ref('Check') }, keys: { type: 'array', items: { type: 'object' } } } },
          archival: string, checkedAt: string, events: { type: 'array', items: { type: 'object' } }, calls: { type: 'object' },
        },
      },
      UnderReview: { type: 'object', required: ['underReview'], properties: { underReview: { const: true }, archival: string, checkedAt: string } },
    },
  },
}); // prettier-ignore
