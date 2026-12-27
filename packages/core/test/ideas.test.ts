/** The idea behind an edit is a fact of the reel: whatever edits it, wherever, the next one knows. */
import { expect, it } from 'vitest'
import { createProject, ideasOf, lastIdeas, noteIdea, Project } from '../src/index.ts'

const reel = (id: string, at: string, had: string[]): Project => ({
  ...createProject({ name: id, now: at }),
  id,
  ideas: { had, at },
})

it('keeps what a reel has had, newest first and each of them once', () => {
  const p = createProject({ name: 'Cats' })
  expect(ideasOf(p)).toEqual([])
  // An edit of another kind has nothing to say in a reel that never had an idea.
  noteIdea(p, undefined)
  expect(p.ideas).toBeUndefined()
  for (const idea of ['chapters', 'collage', 'chapters', undefined, 'match']) noteIdea(p, idea)
  expect(ideasOf(p)).toEqual(['match', 'cut', 'chapters', 'collage'])
  expect(ideasOf(Project.parse(JSON.parse(JSON.stringify(p))))).toEqual(ideasOf(p))
  for (let i = 0; i < 20; i++) noteIdea(p, `idea ${i}`)
  expect(Project.parse(p).ideas!.had).toHaveLength(12)
})

it('tells the last reels by when they got their idea, not by when they were opened', () => {
  const reels = [
    reel('opened again', '2026-01-01T10:00:00.000Z', ['closer', 'pulse']),
    createProject({ name: 'no edit' }),
    reel('last', '2026-01-03T10:00:00.000Z', ['collage']),
    reel('before', '2026-01-02T10:00:00.000Z', ['match', 'collage']),
  ]
  expect(lastIdeas(reels).map((r) => r.idea)).toEqual(['collage', 'match', 'closer'])
  expect(lastIdeas(reels, 1).map((r) => r.id)).toEqual(['last'])
})
