import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import babel from '@rolldown/plugin-babel'
import tailwindcss from '@tailwindcss/vite'
import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import { defineConfig, type Plugin, type UserConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'
import { iconUrl, pwaManifest } from './pwa-manifest.ts'

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version: string
}

/**
 * Commit the bundle is built from: REELFORGE_BUILD_SHA (deploy script), else git, else 'dev'.
 * Written to dist/build.json too; the server reports it so installed PWAs can tell that a
 * newer build is being served and offer "Update available".
 */
const build = ((): { sha: string; date: string } => {
  const env = process.env.REELFORGE_BUILD_SHA
  if (env && /^[0-9a-f]{7,40}$/i.test(env))
    return { sha: env.slice(0, 12).toLowerCase(), date: process.env.REELFORGE_BUILD_DATE ?? '' }
  const git = (args: string[]): string =>
    execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  try {
    return {
      sha: git(['rev-parse', 'HEAD']).slice(0, 12),
      date: git(['log', '-1', '--format=%cI']),
    }
  } catch {
    return { sha: 'dev', date: '' }
  }
})()

const buildInfo = (): Plugin => ({
  name: 'reelforge-build-info',
  apply: 'build',
  generateBundle() {
    this.emitFile({
      type: 'asset',
      fileName: 'build.json',
      source: JSON.stringify({ ...build, version: pkg.version }),
    })
  },
})

const versionIcons = (): Plugin => ({
  name: 'reelforge-version-icons',
  apply: 'build',
  transformIndexHtml: (html) =>
    html.replace(
      /(<link rel="(?:apple-touch-)?icon" href=")([^"]+)/g,
      (_, tag: string, path: string) => tag + iconUrl(path),
    ),
})

/**
 * Home is a lazy chunk, which the browser would ask for only after it has downloaded and run the
 * entry: one more round trip before the first screen. Nearly every start is Home, so the page
 * names its chunks up front.
 */
const preloadHome = (): Plugin => ({
  name: 'reelforge-preload-home',
  apply: 'build',
  transformIndexHtml: {
    order: 'post',
    handler(html, { bundle }) {
      const chunks = Object.values(bundle ?? {}).filter((c) => c.type === 'chunk')
      const home = chunks.find((c) => c.facadeModuleId?.endsWith('/screens/HomeScreen.tsx'))
      if (!home) throw new Error('no chunk for HomeScreen.tsx to preload')
      const files = new Set<string>()
      const add = (file: string) => {
        if (files.has(file)) return
        files.add(file)
        chunks.find((c) => c.fileName === file)?.imports.forEach(add)
      }
      add(home.fileName)
      return [...files]
        .filter((file) => !html.includes(file))
        .map((file) => ({
          tag: 'link',
          attrs: { rel: 'modulepreload', crossorigin: true, href: `/${file}` },
          injectTo: 'head' as const,
        }))
    },
  },
})

/** Backend the dev server proxies `/api` (HTTP + WebSocket) to. */
const apiTarget = process.env.REELFORGE_API ?? 'https://localhost:8443'

export default defineConfig(({ command, mode }) => {
  // A shell-wide NODE_ENV=development (or Playwright's NODE_ENV=test) would otherwise yield
  // React's development bundles and the dev JSX runtime in a production build. Vite reads
  // NODE_ENV after loading this file, so setting it here is the supported override.
  if (command === 'build' && mode === 'production') process.env.NODE_ENV = 'production'
  return config
})

const config: UserConfig = {
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __APP_BUILD__: JSON.stringify(build.sha),
    __APP_BUILD_DATE__: JSON.stringify(build.date),
  },
  plugins: [
    buildInfo(),
    preloadHome(),
    versionIcons(),
    react(),
    // React Compiler (stable Babel build): automatic memoisation keeps the editor's
    // re-render cost proportional to what actually changed.
    babel({ presets: [reactCompilerPreset()] }),
    tailwindcss(),
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      registerType: 'prompt',
      injectRegister: false,
      manifest: pwaManifest,
      injectManifest: {
        // Only the Latin Inter subset is precached; the others load on demand (unicode-range).
        // + the modern libass WASM (text preview offline); the legacy (non-SIMD) worker is
        // only for old browsers and is fetched on demand there instead of precached.
        globPatterns: [
          '**/*.{js,css,html,svg,png,webmanifest}',
          'fonts/inter-latin-wght-normal.woff2',
          'fonts/archivo-wide-latin-wght-normal.woff2',
          'assets/jassub-worker-modern-*.wasm',
        ],
        globIgnores: ['assets/jassub-worker-!(modern)*'],
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        // The fonts a first visit just loaded are taken from the browser's cache, not again.
        dontCacheBustURLsMatching: /^(?:assets|fonts)\//,
        // Fetched one by one, in this order: what a start needs, the editor, then the rest;
        // the text renderer (most of the bytes) last.
        manifestTransforms: [
          (entries) => {
            const rank = (url: string) =>
              /jassub|\.wasm$/.test(url)
                ? 3
                : /^index\.html$|^theme\.js$|^fonts\/|\/(?:index|vendor|HomeScreen)-/.test(url)
                  ? 0
                  : /\/EditorScreen-/.test(url)
                    ? 1
                    : 2
            return {
              manifest: entries.toSorted((a, b) => rank(a.url) - rank(b.url)),
              warnings: [],
            }
          },
        ],
      },
      devOptions: { enabled: false },
    }),
  ],
  // jassub resolves its worker/WASM via `new URL(..., import.meta.url)`; pre-bundling would
  // move the module and break those URLs.
  optimizeDeps: { exclude: ['jassub'] },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: apiTarget, changeOrigin: false, secure: false, ws: true },
    },
  },
  preview: {
    proxy: {
      '/api': { target: apiTarget, changeOrigin: false, secure: false, ws: true },
    },
  },
  build: {
    ...(process.env.RF_E2E_WEB_DIST
      ? { outDir: process.env.RF_E2E_WEB_DIST, emptyOutDir: true }
      : {}),
    target: 'es2023',
    sourcemap: true,
    reportCompressedSize: true,
    rolldownOptions: {
      output: {
        // React, the router and TanStack Query in one long-lived chunk: deploys rarely change
        // it, so a phone re-downloads only the app's own chunks after an update.
        codeSplitting: {
          groups: [
            {
              name: 'vendor',
              test: /[/\\]node_modules[/\\](?:react|react-dom|scheduler|react-router|@tanstack[/\\][^/\\]+)[/\\]/,
            },
          ],
        },
      },
    },
  },
}
