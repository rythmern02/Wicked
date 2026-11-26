import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Simulator suites are in-memory and independent, but the devnet suites
    // share one fee-paying wallet and must not run concurrently.
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 120_000,
    include: ['test/**/*.test.ts'],
  },
});
