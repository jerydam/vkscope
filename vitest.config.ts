import { defineConfig } from 'vitest/config';

const src = (path: string) => new URL(path, import.meta.url).pathname;

export default defineConfig({
  resolve: {
    alias: {
      '@vkscope/core': src('./packages/core/src/index.ts'),
      '@vkscope/stellar': src('./packages/stellar/src/index.ts'),
      '@vkscope/rebuild': src('./packages/rebuild/src/index.ts'),
    },
  },
  test: { include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts'], testTimeout: 60_000 },
});
