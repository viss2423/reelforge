/** The journeys against the app as it is installed: with the keeper that changes the versions. */
import base from './playwright.journeys.config.ts'

// (defineConfig would start this server beside the one of the base, not in its place.)
const [server] = [base.webServer].flat()
if (!server) throw new Error('no server')
export default {
  ...base,
  webServer: {
    ...server,
    reuseExistingServer: false,
    command: 'pnpm run build && node e2e/journeys/installed.mjs',
  },
}
