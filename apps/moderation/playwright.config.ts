import { defineConfig } from '@playwright/test';

import { PORT } from './tests/fake-supabase';

const SITE = 'http://localhost:3199';

// Browser tests (TRD 2.4) against a real build of the page and a stand-in for Supabase. They use the
// Chrome already on the computer, as on GitHub's runners, so nothing extra is downloaded.
export default defineConfig({
  testDir: 'tests',
  workers: 1,
  timeout: 15_000,
  reporter: 'list',
  forbidOnly: !!process.env.CI,
  use: { baseURL: SITE, channel: 'chrome', viewport: { width: 1280, height: 900 } },
  webServer: [
    {
      command: 'node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/fake-supabase.ts',
      port: PORT,
    },
    {
      command: 'pnpm build && pnpm start --port 3199',
      url: `${SITE}/login`,
      timeout: 180_000,
      env: {
        NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${PORT}`,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
      },
    },
  ],
});
