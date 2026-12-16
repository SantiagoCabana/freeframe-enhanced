import { describe, expect, it } from 'vitest'
import { resolveLocale } from '../locale'

describe('locale selection', () => {
  it.each([
    [undefined, 'es-PE,es;q=0.9', 'es'],
    [undefined, 'en-US,en;q=0.9', 'en'],
    [undefined, 'fr-FR,es;q=0.9', 'en'],
    [undefined, 'en;q=0,es;q=0.8', 'es'],
    ['en', 'es-PE', 'en'],
    ['invalid', 'es-PE', 'es'],
    [undefined, null, 'en'],
  ])('resolves %s / %s to %s', (preference, header, expected) => {
    expect(resolveLocale(preference, header)).toBe(expected)
  })
})
