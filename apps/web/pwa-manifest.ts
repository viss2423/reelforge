import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { ManifestOptions } from 'vite-plugin-pwa'

/**
 * The address of an icon changes with its picture: a phone that has seen the old one asks for
 * the new one when the app is put on the Home Screen, instead of using what it kept.
 */
export const iconUrl = (path: string): string => {
  const file = readFileSync(new URL(`./public${path}`, import.meta.url))
  return `${path}?v=${createHash('sha256').update(file).digest('hex').slice(0, 8)}`
}

/** Web app manifest. Colours match the dark theme tokens in src/styles.css. */
export const pwaManifest: Partial<ManifestOptions> = {
  id: '/',
  name: 'ReelForge',
  short_name: 'ReelForge',
  description: 'Make reels from your photos and videos.',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  orientation: 'portrait',
  background_color: '#000000',
  theme_color: '#000000',
  categories: ['photo', 'productivity', 'entertainment'],
  icons: [
    { src: iconUrl('/icons/icon.svg'), sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
    { src: iconUrl('/icons/icon-192.png'), sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: iconUrl('/icons/icon-512.png'), sizes: '512x512', type: 'image/png', purpose: 'any' },
    {
      src: iconUrl('/icons/maskable-512.png'),
      sizes: '512x512',
      type: 'image/png',
      purpose: 'maskable',
    },
  ],
  share_target: {
    action: '/share-target',
    method: 'POST',
    enctype: 'multipart/form-data',
    params: {
      title: 'title',
      text: 'text',
      files: [{ name: 'media', accept: ['video/*', 'image/*', 'audio/*'] }],
    },
  },
}
