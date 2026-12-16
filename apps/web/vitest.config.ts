import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  define: {
    __APP_VERSION__: JSON.stringify('0.0.0-test'),
    __APP_BUILD__: JSON.stringify('test00000000'),
    __APP_BUILD_DATE__: JSON.stringify(''),
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'app',
          environment: 'happy-dom',
          include: ['test/**/*.test.{ts,tsx}'],
          setupFiles: ['test/setup.ts'],
          testTimeout: 60_000,
          restoreMocks: true,
          unstubGlobals: true,
        },
      },
      // Preview engine: pure logic in Node, FFmpeg- and Chromium-gated parity tests.
      './src/preview/vitest.config.ts',
    ],
  },
})
