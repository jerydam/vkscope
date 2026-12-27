import { api, ApiError, HASH } from '@/lib/api';
import { contractsWithKey } from '@/lib/queries';
import { db } from '@/lib/server';

export async function GET(request: Request, { params }: { params: Promise<{ hash: string }> }) {
  const { hash } = await params;
  return api(request, async () => {
    if (!HASH.test(hash)) throw new ApiError(400, 'Give a key hash: 64 lower-case hex digits.');
    return { hash, contracts: await contractsWithKey(db(), hash) };
  });
}
