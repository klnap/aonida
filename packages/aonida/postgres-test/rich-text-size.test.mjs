import { expect, test } from 'vite-plus/test'
import { Model, richText } from '../src/models/declarations.js'
import { defaultRichTextLimits } from '../../modules/content/rich-text/validation.js'
import { scenario } from './testing/management.mjs'

const model = 'guides'
const models = [
  Model({
    name: model,
    localization: 'none',
    lifecycle: { drafts: true, revisions: true },
    schema: { body: richText({ required: false }) },
  }),
]
const document = (text) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
})
const bytes = (value) => Buffer.byteLength(JSON.stringify(value))

test(
  'an oversized normalized document cannot advance a draft or append a revision',
  () =>
    scenario(
      async ({ services: { api } }) => {
        const draft = await api.create({ model, data: { body: document('Original') } })
        const target = { model, id: draft.id }
        const before = await api.findById(target)
        const history = () => api.findRevisions(target)
        const revisions = await history()
        expect(revisions.results).toHaveLength(1)
        const capacity = defaultRichTextLimits.maxBytes - bytes(draft.body) + 'Original'.length
        const exact = 'ł'.repeat(Math.floor(capacity / 2)) + 'x'.repeat(capacity % 2)
        const save = (text) =>
          api.update({ ...target, expectedVersion: draft.version, data: { body: document(text) } })
        expect(bytes(document(exact + '!'))).toBeLessThan(defaultRichTextLimits.maxBytes)
        await expect(save(exact + '!')).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
        expect(await api.findById(target)).toEqual(before)
        expect(await history()).toEqual(revisions)
        const saved = await save(exact)
        expect(bytes(saved.body)).toBe(defaultRichTextLimits.maxBytes)
        expect((await api.findById(target)).body).toEqual(saved.body)
        expect((await history()).results).toHaveLength(revisions.results.length + 1)
      },
      [],
      undefined,
      undefined,
      undefined,
      { models },
    ),
  30000,
)
