import { openApi } from '@/lib/openapi';
import { siteUrl } from '@/lib/server';

export const dynamic = 'force-dynamic';
export const GET = () =>
  Response.json(openApi(siteUrl()), {
    headers: { 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=3600' },
  });
