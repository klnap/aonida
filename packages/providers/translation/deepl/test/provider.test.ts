import { expect, test } from 'vite-plus/test'
import { deeplTranslationProvider } from '../src/index.js'

const input = {
  sourceLocale: 'en-US', targetLocale: 'pt-BR', signal: new AbortController().signal,
  units: [{ id: 'a', text: 'one', context: 'private context' }, { id: 'b', text: 'two' }],
}

test('external translation sends only requested text, propagates cancellation and retains unit order', async () => {
  const authKey = crypto.randomUUID()
  const provider = deeplTranslationProvider({ authKey, plan: 'free', fetch: async (url, init) => {
    expect(url).toBe('https://api-free.deepl.com/v2/translate')
    expect(init?.signal).toBe(input.signal)
    expect(new Headers(init?.headers).get('authorization')).toBe('DeepL-Auth-Key ' + authKey)
    expect(JSON.parse(String(init?.body))).toEqual({ text: ['one', 'two'], source_lang: 'EN', target_lang: 'PT-BR' })
    return Response.json({ translations: [{ text: 'um' }, { text: 'dois' }] })
  } })
  expect(provider.dataBoundary).toBe('external')
  expect(await provider.translate(input)).toEqual({ units: [{ id: 'a', text: 'um' }, { id: 'b', text: 'dois' }] })
})

test('incomplete or failed responses never apply partial translations or repeat provider details', async () => {
  expect(() => deeplTranslationProvider({ authKey: ' ' })).toThrow('authKey')
  for (const body of [null, {}, { translations: [{ text: 'partial' }] }, { translations: [{ text: 'ok' }, { text: 1 }] }]) {
    const provider = deeplTranslationProvider({ authKey: crypto.randomUUID(), fetch: async () => Response.json(body) })
    await expect(provider.translate(input)).rejects.toThrow(/^DeepL returned an invalid translation response\.$/)
  }
  const provider = deeplTranslationProvider({ authKey: crypto.randomUUID(), fetch: async () => new Response('private', { status: 503 }) })
  await expect(provider.translate(input)).rejects.toThrow(/^DeepL translation request failed\.$/)
})
