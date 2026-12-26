import { xdr } from '@stellar/stellar-sdk';

export type Network = 'mainnet' | 'testnet';
export const NETWORKS: Record<Network, { rpc: string; passphrase: string; archive: string }> = {
  mainnet: {
    rpc: 'https://mainnet.sorobanrpc.com',
    passphrase: 'Public Global Stellar Network ; September 2015',
    archive: 'https://history.stellar.org/prd/core-live/core_live_001',
  },
  testnet: {
    rpc: 'https://soroban-testnet.stellar.org',
    passphrase: 'Test SDF Network ; September 2015',
    archive: 'https://history.stellar.org/prd/core-testnet/core_testnet_001',
  },
};

export interface LedgerEntry {
  key: string;
  data: xdr.LedgerEntryData;
  lastModified: number;
  liveUntil: number | null;
}
export class RpcError extends Error {
  override name = 'RpcError';
}

export interface RpcOptions {
  fetch?: typeof fetch;
  retries?: number;
  timeoutMs?: number;
  /** First retry delay. */
  backoffMs?: number;
}

/** A minimal JSON-RPC client. Any failure throws, so an outage can never look like missing data. */
export class StellarRpc {
  readonly #fetch: typeof fetch;
  constructor(
    readonly url: string,
    readonly options: RpcOptions = {},
  ) {
    this.#fetch = options.fetch ?? fetch;
  }

  async call<T>(method: string, params?: unknown): Promise<T> {
    const retries = this.options.retries ?? 4;
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await this.#fetch(this.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params === undefined ? {} : { params }) }),
          signal: AbortSignal.timeout(this.options.timeoutMs ?? 30_000),
        });
        if (!res.ok) throw new RpcError(`${method}: HTTP ${res.status}`);
        const body = (await res.json()) as { result?: T; error?: { code: number; message: string } };
        if (body.error) throw new RpcError(`${method}: ${body.error.message} (${body.error.code})`);
        if (body.result === undefined) throw new RpcError(`${method}: empty response`);
        return body.result;
      } catch (e) {
        if (attempt >= retries) throw e instanceof RpcError ? e : new RpcError(`${method}: ${String(e)}`);
        await new Promise((r) => setTimeout(r, (this.options.backoffMs ?? 500) * 2 ** attempt));
      }
    }
  }

  /** Entries that exist and are not archived. Missing keys are simply absent from the result. */
  async getLedgerEntries(keys: xdr.LedgerKey[]): Promise<{ latestLedger: number; entries: LedgerEntry[] }> {
    const entries: LedgerEntry[] = [];
    let latestLedger = Number.MAX_SAFE_INTEGER;
    for (let i = 0; i < Math.max(keys.length, 1); i += 200) {
      const r = await this.call<{
        latestLedger: number;
        entries?: { key: string; xdr: string; lastModifiedLedgerSeq: number; liveUntilLedgerSeq?: number }[];
      }>('getLedgerEntries', { keys: keys.slice(i, i + 200).map((k) => k.toXdr('base64')) });
      latestLedger = Math.min(latestLedger, r.latestLedger);
      for (const e of r.entries ?? []) {
        entries.push({
          key: e.key,
          data: xdr.LedgerEntryData.fromXdr(e.xdr, 'base64'),
          lastModified: e.lastModifiedLedgerSeq,
          liveUntil: e.liveUntilLedgerSeq ?? null,
        });
      }
    }
    return { latestLedger, entries };
  }
}
