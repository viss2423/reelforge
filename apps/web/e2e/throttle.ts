/**
 * `test` with an automatic CPU slow-down for reproducing load-only failures:
 * `RF_E2E_CPU_THROTTLE=4` runs every page at a quarter of the CPU (CDP
 * `Emulation.setCPUThrottlingRate`, Chromium only — WebKit runs unthrottled), which is
 * roughly a 2-core CI runner that is also running the server. Unset, it does nothing.
 */
import { test as base } from '@playwright/test'

const RATE = Number(process.env.RF_E2E_CPU_THROTTLE ?? 0)

export const test = base.extend<{ cpuThrottle: void }>({
  cpuThrottle: [
    async ({ page, browserName }, use) => {
      if (RATE > 1 && browserName === 'chromium') {
        const cdp = await page.context().newCDPSession(page)
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: RATE })
      }
      await use()
    },
    { auto: true },
  ],
})

export { expect } from '@playwright/test'
