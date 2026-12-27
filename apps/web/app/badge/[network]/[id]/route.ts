import type { NextRequest } from 'next/server';
import { loadPublicReport } from '@vkscope/db';
import { CONTRACT, NETWORK } from '@/lib/api';
import { BADGES, badgeSvg, badgeValue, type BadgeName } from '@/lib/badge';
import { db } from '@/lib/server';

export async function GET(request: NextRequest, { params }: { params: Promise<{ network: string; id: string }> }) {
  const { network, id } = await params;
  const contract = id.replace(/\.svg$/, '');
  const asked = request.nextUrl.searchParams.get('fact') ?? 'circuit';
  const name: BadgeName = Object.hasOwn(BADGES, asked) ? (asked as BadgeName) : 'circuit';
  let value = 'unknown';
  if (NETWORK.test(network) && CONTRACT.test(contract)) {
    // A failure on our side must not leave an old claim standing in a cache.
    value = await loadPublicReport(db(), network, contract).then((v) => badgeValue(name, v)).catch(() => 'unknown'); // prettier-ignore
  }
  return new Response(badgeSvg(BADGES[name], value), {
    headers: {
      'content-type': 'image/svg+xml; charset=utf-8',
      'cache-control': 'public, max-age=300, s-maxage=300',
      'content-security-policy': "default-src 'none'",
      'x-content-type-options': 'nosniff',
    },
  });
}
