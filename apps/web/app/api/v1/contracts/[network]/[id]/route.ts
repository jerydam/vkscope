import { loadPublicReport } from '@vkscope/db';
import { api, ApiError, CONTRACT, NETWORK } from '@/lib/api';
import { callsFor } from '@/lib/queries';
import { db } from '@/lib/server';

export async function GET(request: Request, { params }: { params: Promise<{ network: string; id: string }> }) {
  const { network, id } = await params;
  return api(request, async () => {
    if (!NETWORK.test(network) || !CONTRACT.test(id)) throw new ApiError(400, 'Give a network and a contract ID.');
    const view = await loadPublicReport(db(), network, id);
    if (!view) throw new ApiError(404, 'This contract is not in the census.');
    return { ...view, calls: 'underReview' in view ? null : await callsFor(db(), network, id) };
  });
}
