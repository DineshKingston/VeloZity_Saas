import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Load .env before tests (needed for REDIS_URL, DATABASE_URL)
    setupFiles: ['dotenv/config'],
    // Run tests sequentially to avoid Redis key collisions between suites
    pool: 'forks',
    maxWorkers: 1,
    isolate: false,
  },
});
