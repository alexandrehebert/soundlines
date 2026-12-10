import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { mediaDirectory } from '@soundlines/media/source'
import { expect, it } from 'vitest'
import graph from '../data/graph.json'
import { PENDING_GENRE_PREVIEWS, hasGenrePreview } from './genrePreviews.ts'

const genreIds = graph.nodes.filter(({ type }) => type === 'genre').map(({ id }) => id)

it('ships exactly one ACE-Step preview for every genre not pending a preview', () => {
  const files = readdirSync(join(mediaDirectory, 'genre-previews/'))
  const expected = genreIds
    .filter(hasGenrePreview)
    .map((id) => `${id.slice('genre:'.length)}.m4a`)
  expect(files.sort()).toEqual(expected.sort())
})

it('only lists existing genres as pending previews', () => {
  expect([...PENDING_GENRE_PREVIEWS].filter((id) => !genreIds.includes(id))).toEqual([])
})

it('keeps the sludge metal preview hidden until it is produced', () => {
  expect(hasGenrePreview('genre:sludge-metal')).toBe(false)
})
