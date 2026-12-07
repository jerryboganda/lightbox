import { defineConfig } from 'vitest/config';

export default defineConfig({
  oxc: { jsx: { runtime: 'automatic' } }, // lets tests import the React islands
  test: {
    include: ['tests/unit/**/*.test.ts'],
    env: { DB_PATH: ':memory:' },
    // Integration tests may load the full export from inside a test.
    testTimeout: 30_000,
  },
});
