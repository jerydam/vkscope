import { defineConfig } from '@playwright/test';

const port = 3950;
// Starts the whole stack with an empty database of its own. Run `pnpm build` first.
export default defineConfig({
  testDir: 'e2e',
  timeout: 45_000,
  workers: 4,
  retries: 0,
  reporter: 'list',
  use: { baseURL: `http://localhost:${port}`, trace: 'retain-on-failure' },
  webServer: {
    command: 'node ../../scripts/local.mjs',
    url: `http://localhost:${port}/api/v1/openapi.json`,
    timeout: 60_000,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
    env: {
      WEB_PORT: String(port),
      PG_PORT: '3952',
      NO_INDEXER: '1',
      LOCAL_DIR: process.env['E2E_DIR'] ?? '../../.local/e2e',
    },
  },
});
