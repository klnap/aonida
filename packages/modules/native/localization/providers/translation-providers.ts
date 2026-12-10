import type { TranslationProvider, TranslationRequest, TranslationResult } from '../translation.js'

export interface DeepLTranslationOptions {
  /** Read from server-only environment/configuration. It is never returned by status or diagnostic APIs. */
  readonly authKey: string
  readonly plan?: 'free' | 'pro'
  /** Primarily useful for controlled tests and private gateways. */
  readonly fetch?: typeof fetch
}

/** DeepL text translation over its REST API. Calling this provider can incur account usage. */
export function deeplTranslationProvider(options: DeepLTranslationOptions): TranslationProvider {
  if (typeof options.authKey !== 'string' || !options.authKey.trim()) throw new TypeError('DeepL authKey must be a non-empty server-side credential.')
  const endpoint = options.plan === 'free' ? 'https://api-free.deepl.com/v2/translate' : 'https://api.deepl.com/v2/translate'
  const send = options.fetch ?? globalThis.fetch

  return {
    dataBoundary: 'external',
    async translate(request: TranslationRequest): Promise<TranslationResult> {
      const response = await send(endpoint, {
        method: 'POST',
        headers: {
          authorization: `DeepL-Auth-Key ${options.authKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          text: request.units.map(unit => unit.text),
          source_lang: languageCode(request.sourceLocale, true),
          target_lang: languageCode(request.targetLocale),
        }),
        signal: request.signal,
      })
      if (!response.ok) throw new Error('DeepL translation request failed.')
      const result: unknown = await response.json()
      if (!isRecord(result) || !Array.isArray(result.translations) || result.translations.length !== request.units.length) {
        throw new Error('DeepL returned an invalid translation response.')
      }
      return {
        units: result.translations.map((entry, index) => {
          if (!isRecord(entry) || typeof entry.text !== 'string') throw new Error('DeepL returned an invalid translation response.')
          return { id: request.units[index]!.id, text: entry.text }
        }),
      }
    },
  }
}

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

function languageCode(locale: string, source = false): string {
  return (source ? locale.split('-').slice(0, 1) : locale.split('-')).map(part => part.toUpperCase()).join('-')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
