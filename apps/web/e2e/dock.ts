/**
 * Editor shell helpers shared by the mocked and real-server specs: the tool dock (one
 * scrolling row of every tool), the preview's "⋯" menu and the timeline options.
 */
import { expect, type Page } from '@playwright/test'

/** A tool button in the dock itself. */
export const dockTool = (page: Page, id: string) =>
  page.getByRole('toolbar', { name: 'Tools' }).locator(`[data-tool="${id}"]`)

/** Activates tool `id` from the dock (scrolling it into view when it is off to the side). */
export const openTool = async (page: Page, id: string): Promise<void> => {
  await dockTool(page, id).click()
}

/** Opens the chat from the dock's AI tool. */
export const openAiChat = async (page: Page): Promise<void> => {
  const chat = page.getByTestId('reel-chat')
  if (!(await chat.isVisible())) await dockTool(page, 'ai').click()
  await expect(chat).toBeVisible()
}

/** Opens the list of AI tools (behind the chat's Tools shortcut). */
export const openAiTools = async (page: Page): Promise<void> => {
  const tools = page.getByRole('region', { name: 'AI tools' })
  if (await tools.isVisible()) return
  await openAiChat(page)
  await page.getByTestId('chat-tool-tools').click()
  await expect(tools).toBeVisible()
}

/**
 * Opens the media library from an empty AI chat: the chat's own button, or on a phone the one
 * on the empty picture (it has room for one).
 */
export const addFirstClips = async (page: Page): Promise<void> => {
  await page.getByRole('button', { name: 'Add clips' }).last().click()
}

/** Runs Auto edit with defaults unless a specific style is under test. */
export const autoEditClips = async (page: Page, style?: string): Promise<void> => {
  await openAiChat(page)
  const run = page.getByRole('button', { name: 'Edit my reel' })
  const styles = page.getByRole('radiogroup', { name: 'Style', exact: true })
  // A phone keeps the styles behind the Auto edit tool; a wide window shows them at once.
  const missing = style ? !(await styles.isVisible()) : !(await run.isVisible())
  if (missing) await page.getByTestId('chat-tool-auto-edit').click()
  // The chat's own card appears once its messages have loaded, which can be after the look
  // above: then both are there, and the one just opened is the last.
  if (style) await styles.last().getByRole('radio', { name: style, exact: true }).click()
  await run.last().click()
}

/** Clicks an item (by test id) in the preview's "⋯" menu (in the editor's top bar). */
export const stageOption = async (page: Page, testId: string): Promise<void> => {
  await page.getByTestId('stage-more').click()
  await page.getByTestId(testId).click()
}

/** Turns a timeline edit mode on from the timeline options, then closes them. */
export const enableEditMode = async (
  page: Page,
  testId: 'ripple-toggle' | 'roll-toggle',
): Promise<void> => {
  await page.getByTestId('timeline-options').click()
  const toggle = page.getByTestId(testId)
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Escape')
  await expect(toggle).toBeHidden()
}
