import type { NextRequest } from 'next/server';
import { api, ApiError } from '@/lib/api';
import { listContracts, readFilters } from '@/lib/queries';
import { db } from '@/lib/server';

export const GET = (request: NextRequest) =>
  api(request, async () => {
    const p = request.nextUrl.searchParams;
    const limit = Number(p.get('limit') ?? 50);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new ApiError(400, 'limit must be from 1 to 200');
    const { total, rows, next } = await listContracts(
      db(),
      readFilters((n) => p.get(n)),
      p.get('cursor'),
      limit,
    );
    return { total, next, contracts: rows };
  });
