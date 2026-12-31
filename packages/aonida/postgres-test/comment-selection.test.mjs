import { Model, array, richText, text } from '../src/models/declarations.js'
import { expect, test } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'

const selectionStory = Model({
  name: 'selectionStory',
  localization: 'field',
  lifecycle: { drafts: true, revisions: true },
  schema: {
    title: text({ required: true, localized: true }),
    sections: array({ required: false, localized: true, fields: {
      body: richText({ required: false, localized: true }),
    } }),
  },
})

test('a nested field thread stays with its verified row and hides when that row is removed', () =>
  scenario(async ({ dashboard }) => {
    const client = await dashboard()
    const phrase = 'A duplicate phrase from 1923.'
    const richText = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: phrase }] }] }
    const { document } = await client.createDocument('selectionStory', { locale: 'pl', data: {
      title: 'Selection fixture', sections: [{ body: richText }, { body: richText }],
    } })
    const [first, selected] = document.sections
    expect(first.id).not.toBe(selected.id)
    const anchor = { scope: 'localized', locale: 'pl', path: ['sections', '@' + selected.id, 'body'] }
    const { threadId } = await client.changeComment('selectionStory', document.id, 'draft', {
      action: 'create', anchor, content: [{ type: 'text', text: 'Discuss the second occurrence.' }],
    }, 'pl')
    const thread = async () => (await client.commentThread('selectionStory', document.id, 'draft', threadId, undefined, 'pl')).thread
    expect(await thread()).toMatchObject({ anchor, unavailable: false })

    const reordered = await client.updateDocument('selectionStory', document.id, {
      locale: 'pl', scope: 'localized', expectedVersion: document.version,
      data: { sections: [...document.sections].reverse() },
    })
    expect(await thread()).toMatchObject({ anchor, unavailable: false })
    const moved = (await client.getDocument('selectionStory', document.id, 'pl')).document
    expect(moved.sections.map(row => row.id)).toEqual([selected.id, first.id])
    expect(moved.sections[0].body.content[0].content[0].text).toBe(phrase)

    await client.updateDocument('selectionStory', document.id, {
      locale: 'pl', scope: 'localized', expectedVersion: reordered.document.version,
      data: { sections: moved.sections.filter(row => row.id !== selected.id) },
    })
    const unavailable = await thread()
    expect(unavailable).toMatchObject({ anchor, unavailable: true })
    expect(JSON.stringify(unavailable)).not.toContain(phrase)
  }, [], undefined, (_request, actor) => ({
    actor: { id: actor.id, name: actor.name },
    allows: () => true,
    mentionable: async () => [],
  }), undefined, { models: [selectionStory] })
)
