/** The ways of a person with an iPhone, on GitHub's computers. Not part of the checks. */
import { devices } from '@playwright/test'
import { defineConfig } from '@playwright/test'
import base from './playwright.config.ts'

export default defineConfig(base, {
  testDir: './e2e/journeys',
  retries: 0,
  timeout: 45 * 60_000,
  reporter: 'list',
  use: {
    actionTimeout: 20_000,
    trace: 'off',
    video: { mode: 'on', size: { width: 440, height: 956 } },
    storageState: { cookies: [], origins: [] },
  },
  projects: [
    {
      name: 'iPhone 17 Pro Max',
      use: {
        ...devices['iPhone 16'],
        viewport: { width: 440, height: 956 },
        screen: { width: 440, height: 956 },
        deviceScaleFactor: 2,
        serviceWorkers: 'block',
      },
    },
  ],
})
