import { api } from '@/lib/api';
import { stats } from '@/lib/queries';
import { db } from '@/lib/server';

export const GET = (request: Request) => api(request, async () => ({ networks: await stats(db()) }));
