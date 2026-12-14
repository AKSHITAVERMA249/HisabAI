import fs from 'node:fs';
import { defineConfig, devices } from '@playwright/test';

const hasMacChrome =
  process.platform === 'darwin' && fs.existsSync('/Applications/Google Chrome.app');

const apiPort = process.env.E2E_API_PORT ?? '3101';
const webPort = process.env.E2E_WEB_PORT ?? '5174';
const apiUrl = `http://localhost:${apiPort}`;
const webUrl = `http://localhost:${webPort}`;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: webUrl,
    trace: 'on-first-retry',
    ...(hasMacChrome ? { channel: 'chrome' } : {}),
  },
  projects: [
    {
      name: 'mobile-chromium',
      use: {
        ...devices['Pixel 5'],
        ...(hasMacChrome ? { channel: 'chrome' } : {}),
      },
    },
  ],
  webServer: [
    {
      command: 'pnpm --filter @hisabai/api exec tsx src/index.ts',
      url: `${apiUrl}/health`,
      cwd: '../..',
      env: {
        PORT: apiPort,
        API_PUBLIC_URL: apiUrl,
        WEB_APP_URL: webUrl,
        CORS_ALLOWED_ORIGINS: webUrl,
        RATE_LIMIT_MAX_REQUESTS: '500',
      },
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: `pnpm --filter @hisabai/web exec vite --port ${webPort} --strictPort`,
      url: `${webUrl}/login`,
      cwd: '../..',
      env: {
        VITE_API_BASE_URL: apiUrl,
      },
      reuseExistingServer: false,
      timeout: 30_000,
    },
  ],
});
