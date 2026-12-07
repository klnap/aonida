import { en } from './translations/en.js'
import type { DashboardTranslations } from './types.js'
import type { TranslationMessages } from '@klnap/cms-backend/browser'

export const builtInDashboardTranslations = { en } satisfies Readonly<Record<string, DashboardTranslations>>

export function validateDashboardOverrides(
  overrides: readonly (readonly [string, TranslationMessages])[],
  moduleDefaults: readonly TranslationMessages[],
): void {
  for (const [language, resource] of overrides) {
    assertOverrides(resource, [en, ...moduleDefaults], language)
  }
}

function assertOverrides(overrides: TranslationMessages, originals: readonly TranslationMessages[], path: string): void {
  for (const [key, message] of Object.entries(overrides)) {
    const location = `${path}.${key}`
    const base = key.replace(/_(?:zero|one|two|few|many|other)$/, '')
    const candidates = originals.flatMap(original => {
      if (Object.hasOwn(original, key)) return [original[key]!]
      return base !== key && Object.hasOwn(original, `${base}_other`) ? [original[`${base}_other`]!] : []
    })
    if (typeof message === 'string') {
      const originals = candidates.filter((candidate): candidate is string => typeof candidate === 'string')
      if (!originals.length) throw new Error(`Unknown Dashboard message: ${location}`)
      const expected = new Set(originals.flatMap(placeholders))
      const actual = new Set(placeholders(message))
      if ([...actual].some(name => !expected.has(name)) || [...expected].some(name => !actual.has(name) && !(name === 'count' && base !== key))) {
        throw new Error(`Invalid interpolation parameters in Dashboard message: ${location}`)
      }
    } else {
      const groups = candidates.filter((candidate): candidate is TranslationMessages => typeof candidate !== 'string')
      if (!groups.length) throw new Error(`Unknown Dashboard translation group: ${location}`)
      assertOverrides(message, groups, location)
    }
  }
}

function placeholders(message: string): string[] {
  return [...message.matchAll(/\{\{\s*-?\s*([^},\s]+)[^}]*\}\}/g)].map(match => match[1]!)
}
