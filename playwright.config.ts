import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env.E2E_PORT) || 4400; // parallel worktrees each take their own port
// A real OPENCODE_API_KEY in the shell must never reach the test server; only the localhost mock gateway may enable AI.
const MOCK_AI = /^http:\/\/(localhost|127\.0\.0\.1):\d+/.test(process.env.AI_BASE_URL ?? '');
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: `http://localhost:${PORT}`, trace: 'retain-on-failure', channel: 'chromium' },
  projects: [
    { name: 'setup', testMatch: /setup\.ts/ },
    {
      name: 'desktop',
      use: {
        ...devices['Desktop Chrome'],
        channel: 'chromium',
        viewport: { width: 1280, height: 800 },
        storageState: 'test-results/auth.json',
      },
      dependencies: ['setup'],
      testIgnore: /setup\.ts/,
    },
    {
      name: 'mobile',
      use: { ...devices['Pixel 7'], channel: 'chromium', storageState: 'test-results/auth-mobile.json' }, // its own account
      dependencies: ['setup'],
      testIgnore: /setup\.ts/,
    },
  ],
  webServer: {
    // A leftover write-ahead log must go with the database it belonged to.
    command:
      "node -e \"for(const f of ['','-wal','-shm'])require('fs').rmSync('data/e2e.db'+f,{force:true})\" && node dist/server/entry.mjs",
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: false,
    env: {
      PORT: String(PORT),
      HOST: 'localhost',
      DB_PATH: './data/e2e.db',
      ADMIN_USERNAME: 'e2e',
      ADMIN_DISPLAY_NAME: 'E2E Tester',
      ADMIN_INITIAL_PASSWORD: 'e2e-initial-pass-1',
      ...(MOCK_AI ? {} : { OPENCODE_API_KEY: '' }),
    },
  },
});
