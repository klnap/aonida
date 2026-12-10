import type { TranslationProvider } from '../translation.js'

/** A repeatable, visibly synthetic provider for local development and structural tests. */
export function deterministicTranslationProvider(): TranslationProvider {
  return {
    dataBoundary: 'local',
    async translate(request) {
      return {
        units: request.units.map(unit => ({ id: unit.id, text: `[${request.targetLocale}] ${unit.text}` })),
      }
    },
  }
}
