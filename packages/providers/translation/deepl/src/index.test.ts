import { describe, expect, test } from 'bun:test'
import { deeplTranslationProvider } from './index.js'

describe('DeepL translation provider', () => {
  test('sends content to the selected DeepL endpoint and maps translated units', async () => {
    let requestUrl = ''
    let request: RequestInit | undefined
    const provider = deeplTranslationProvider({
      authKey: 'secret',
      plan: 'free',
      fetch: async (input, init) => {
        requestUrl = String(input)
        request = init
        return Response.json({ translations: [{ text: 'Bonjour' }] })
      },
    })

    const result = await provider.translate({
      sourceLocale: 'en-US',
      targetLocale: 'fr-FR',
      units: [{ id: 'title', text: 'Hello' }],
      signal: new AbortController().signal,
    })

    expect(provider.dataBoundary).toBe('external')
    expect(requestUrl).toBe('https://api-free.deepl.com/v2/translate')
    expect(new Headers(request?.headers).get('authorization')).toBe('DeepL-Auth-Key secret')
    expect(JSON.parse(String(request?.body))).toEqual({ text: ['Hello'], source_lang: 'EN', target_lang: 'FR-FR' })
    expect(result.units).toEqual([{ id: 'title', text: 'Bonjour' }])
  })

  test('rejects invalid credentials and malformed provider results', async () => {
    expect(() => deeplTranslationProvider({ authKey: '  ' })).toThrow('DeepL authKey must be a non-empty server-side credential.')
    const provider = deeplTranslationProvider({
      authKey: 'secret',
      fetch: async () => Response.json({ translations: [] }),
    })

    await expect(provider.translate({
      sourceLocale: 'en',
      targetLocale: 'fr',
      units: [{ id: 'title', text: 'Hello' }],
      signal: new AbortController().signal,
    })).rejects.toThrow('DeepL returned an invalid translation response.')
  })
})
