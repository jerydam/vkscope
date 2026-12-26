import { readFileSync } from 'node:fs';
import { zstdDecompressSync } from 'node:zlib';
import { StrKey } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { findCalls, ledgerFile, NETWORKS, scanCalls } from '../src/index.js';

const file = readFileSync(new URL('../../../fixtures/ledgers/mainnet-66192567.xdr.zst', import.meta.url));
const USDC = 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75';
const { passphrase } = NETWORKS.mainnet;

describe('observed calls in a real ledger', () => {
  it('finds an indirect call and its transaction', () => {
    const calls = findCalls(zstdDecompressSync(file), new Map([[USDC, StrKey.decodeContract(USDC)]]), passphrase);
    // RPC getTransaction confirms this hash, ledger and success.
    expect(calls).toEqual([
      {
        ledger: 66192567,
        transaction: '7862b8094287b18d8fabb56737ae1de2781ce73b1ff5bcf2acc441de2e7ee9ad',
        entry: 'CBZL2IH7F6BIDAA3WBNXYKIXSATJGMSW7K5P5MJ6STX5RXN47TZJDF5T',
        fn: 'mint_and_forward',
        verifier: USDC,
        keys: [],
      },
    ]);
  });
  it('finds nothing for a contract that was not loaded', () => {
    const other = StrKey.encodeContract(Buffer.alloc(32, 7));
    expect(findCalls(zstdDecompressSync(file), new Map([[other, Buffer.alloc(32, 7)]]), passphrase)).toEqual([]);
  });
  it('names files the way the lake does', () => {
    expect(ledgerFile(66192575)).toBe('FC0E3BFF--66176000-66239999/FC0DFB40--66192575.xdr.zst');
  });
  it('reads a range, and fails when a ledger is missing', async () => {
    const serve = async (url: string | URL | Request) =>
      String(url).includes('--66192567.') ? new Response(new Uint8Array(file)) : new Response('', { status: 404 });
    const options = { fetch: serve as typeof fetch, parallel: 2 };
    expect(await scanCalls('mainnet', passphrase, [USDC], 66192567, 66192567, options)).toHaveLength(1);
    await expect(scanCalls('mainnet', passphrase, [USDC], 66192567, 66192568, options)).rejects.toThrow('returned 404');
  });
});
