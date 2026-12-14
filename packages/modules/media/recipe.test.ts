import { describe, expect, test } from 'vite-plus/test'
import { validateMediaRecipe } from './recipe.js'

describe('validateMediaRecipe', () => {
  test('canonicalizes supported recipes without changing media-specific options', () => {
    expect(validateMediaRecipe({
      kind: 'image', crop: { x: 0.1, y: 0.2, width: 0.5, height: 0.4 }, rotation: 1,
      output: { format: 'image/webp', quality: 0.8 },
    })).toEqual({
      kind: 'image', crop: { x: 0.1, y: 0.2, width: 0.5, height: 0.4 }, rotation: 1,
      output: { format: 'image/webp', quality: 0.8 },
    })
    expect(validateMediaRecipe({ kind: 'audio', trim: { start: 2, end: 9 }, fadeIn: 1,
      normalizeLoudness: -16, output: { format: 'audio/wav', sampleRate: 48_000, channels: 2 } })).toEqual({
      kind: 'audio', trim: { start: 2, end: 9 }, fadeIn: 1, normalizeLoudness: -16,
      output: { format: 'audio/wav', sampleRate: 48_000, channels: 2 },
    })
  })

  test('rejects invalid crops, empty ranges, unsupported encodings and values outside bounds', () => {
    expect(() => validateMediaRecipe({ kind: 'image', crop: { x: 0.8, y: 0, width: 0.3, height: 1 }, output: { format: 'image/png' } })).toThrow()
    expect(() => validateMediaRecipe({ kind: 'video', trim: { start: 3, end: 3 }, output: { format: 'video/mp4' } })).toThrow()
    expect(() => validateMediaRecipe({ kind: 'audio', gain: 9, output: { format: 'audio/wav' } })).toThrow()
    expect(() => validateMediaRecipe({ kind: 'image', output: { format: 'image/gif' } })).toThrow()
  })

  test('does not accept image operations as an audio recipe', () => {
    expect(() => validateMediaRecipe({ kind: 'audio', brightness: 1.2, output: { format: 'audio/wav' } })).toThrow()
  })
})
