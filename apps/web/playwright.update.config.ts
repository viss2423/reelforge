/** The journeys against the app as it is installed: with the keeper that changes the versions. */
import { defineConfig, type PlaywrightTestConfig } from '@playwright/test'
import base from './playwright.journeys.config.ts'

export default defineConfig(base, {
  webServer: {
    ...(base.webServer as Exclude<PlaywrightTestConfig['webServer'], unknown[] | undefined>),
    reuseExistingServer: false,
    command: 'pnpm run build && node e2e/journeys/installed.mjs',
  },
})
