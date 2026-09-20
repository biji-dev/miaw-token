import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@miaw-token/core': fileURLToPath(new URL('./packages/core/src/index.ts', import.meta.url)),
      '@miaw-token/ai': fileURLToPath(new URL('./packages/ai/src/index.ts', import.meta.url))
    }
  },
  test: {
    environment: 'node',
    include: ['packages/**/*.test.{ts,tsx}'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html']
    }
  }
});
