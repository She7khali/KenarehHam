import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // Each test file boots its own embedded Postgres; keep files isolated.
    pool: 'forks',
    poolOptions: { forks: { singleFork: false } },
  },
});
