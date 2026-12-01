/** Theme preference: follows the system until the user picks Dark or Light. */
import { afterEach, describe, expect, it, vi } from 'vitest'

const prefersLight = (light: boolean) =>
  vi.stubGlobal(
    'matchMedia',
    (query: string) =>
      ({
        matches: light && query.includes('light'),
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }) as unknown as MediaQueryList,
  )

const load = async () => {
  vi.resetModules()
  return import('@/app/theme.ts')
}

afterEach(() => {
  localStorage.clear()
  vi.unstubAllGlobals()
})

describe('theme', () => {
  it('defaults to System and follows the OS colour scheme', async () => {
    prefersLight(true)
    const theme = await load()
    theme.applyTheme()
    expect(document.documentElement.dataset.theme).toBe('light')
    prefersLight(false)
    theme.applyTheme()
    expect(document.documentElement.dataset.theme).toBe('dark')
  })

  it('keeps an explicit choice regardless of the OS', async () => {
    prefersLight(true)
    localStorage.setItem('rf.theme', 'dark')
    const theme = await load()
    theme.applyTheme()
    expect(document.documentElement.dataset.theme).toBe('dark')
    theme.setThemePref('light')
    expect(localStorage.getItem('rf.theme')).toBe('light')
    expect(document.documentElement.dataset.theme).toBe('light')
  })
})
