import { defineConfig } from 'vitest/config';

/**
 * Integration tests against a REAL Redis (or Valkey) server: they run the production Lua scripts, so they are the
 * proof of atomicity, TTL behaviour, NOSCRIPT recovery and reconnection that the unit fakes cannot give.
 *
 *   REDIS_TEST_URL=redis://127.0.0.1:6379 npm run test:redis
 *
 * Without REDIS_TEST_URL every test is reported as skipped (never as passed). Use a throwaway server: the suite
 * writes only under a random key prefix and deletes it afterwards, but it also runs SCRIPT FLUSH and CLIENT KILL.
 */
export default defineConfig({
  test: {
    include: ['tests/integration-redis/**/*.test.ts'],
    environment: 'node',
    testTimeout: 30_000,
    hookTimeout: 30_000,
    restoreMocks: true,
    // One file, sequential: CLIENT KILL and SCRIPT FLUSH affect every connection to the server.
    fileParallelism: false,
  },
});
