import { mkdir, writeFile, rm } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { assetVisualStats } from '../../src/ai/llm/visual.ts'
import { assetDir, assetFile } from '../../src/paths.ts'
import { tempData, realToolchain, lavfi } from '../helpers.ts'

it('reuses only successful visual analysis while both sprite files are unchanged', async (ctx) => {
  const tools = await realToolchain()
  if (!tools) return ctx.skip()
  const { paths, cleanup } = await tempData()
  const asset = { id: 'sprite', name: 'sample.mp4' }
  const jpg = assetFile(paths, asset, 'thumbs')
  const index = assetFile(paths, asset, 'thumbsIndex')
  const scan = (signal?: AbortSignal) => assetVisualStats(tools.ffmpeg, paths, asset, signal)
  try {
    await mkdir(assetDir(paths, asset.id))
    expect(await scan()).toBeUndefined()
    const ix = { columns: 2, rows: 1, tileWidth: 16, tileHeight: 16, count: 2, interval: 1 }
    await writeFile(index, JSON.stringify(ix))
    const paint = (color: string) =>
      lavfi(
        tools,
        jpg,
        ['-f', 'lavfi', '-i', 'color=c=' + color + ':s=32x16'],
        ['-frames:v', '1', '-threads', '1'],
      )
    await paint('black')
    const first = await scan()
    expect(first).toHaveLength(2)
    expect(await scan()).toBe(first)
    expect(await scan(AbortSignal.abort())).toBeUndefined()
    await writeFile(index, JSON.stringify({ ...ix, interval: 1000 }))
    expect((await scan())?.[1]?.t).toBe(1000)
    await rm(jpg)
    await paint('white')
    expect((await scan())?.[0]?.brightness).toBeGreaterThan(0.9)
    await rm(index)
    expect(await scan()).toBeUndefined()
  } finally {
    await cleanup()
  }
})
