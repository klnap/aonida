import { expect, test } from 'vite-plus/test'
import { Model, reference, text } from '../models/declarations.js'
import { factories } from './factories.js'

const author = Model({ name: 'author', schema: { name: text() } })
const article = Model({ name: 'article', schema: { title: text(), author: reference('author') } })
const now = '2026-01-01T00:00:00Z'

test('fixture sequences are local to the model and run, with reproducible values and overrides', () => {
  function sample(seed: number) {
    const run = factories({ seed, now })
    const authors = run.define(author, ({ key }) => ({ name: key }))
    const articles = run.define(article, ({ sequence, random }) => ({ title: sequence + '-' + random(), author: 'assigned' }))
    const rows = articles.buildMany(20, { author: 'selected' })
    expect(rows[19]).toMatchObject({ key: 'article:20', data: { author: 'selected' } })
    expect(authors.build()).toMatchObject({ key: 'author:1', data: { name: 'author:1' } })
    expect(() => authors.build({ ...JSON.parse('{"unknown":true}') })).toThrow('author.unknown')
    expect(authors.build({ name: 'Example' })).toMatchObject({ key: 'author:2', data: { name: 'Example' } })
    return rows
  }
  expect(sample(42)).toEqual(sample(42))
  expect(sample(42)).not.toEqual(sample(43))
})

test('plans logical references before writes and preserves ordered child links', () => {
  const anthology = Model({ name: 'anthology', schema: {
    credits: reference('author', { many: true, fields: { role: text() } }),
  } })
  const run = factories({ seed: 7, now })
  const writers = run.define(author, ({ key }) => ({ name: key })).buildMany(2)
  const book = run.define(anthology, () => ({ credits: [
    { target: 'author:2', metadata: { role: 'editor' } },
    { target: 'author:1', metadata: { role: 'writer' } },
  ] })).build()
  const plan = run.plan([book, ...writers])
  expect(plan.map(step => step.key)).toEqual(['author:1', 'author:2', 'anthology:1'])
  expect(plan[2]!.dependencies).toEqual(['author:2', 'author:1'])
  expect(() => plan[2]!.resolve(new Map())).toThrow('credits[0].target')
  expect(plan[2]!.resolve(new Map([['author:1', 'a'], ['author:2', 'b']])).data.credits).toEqual([
    { target: 'b', metadata: { role: 'editor' } },
    { target: 'a', metadata: { role: 'writer' } },
  ])
  expect(() => run.plan([book])).toThrow('credits[0].target')
  const node = Model({ name: 'node', schema: { peer: reference('node') } })
  const cycle = run.define(node, ({ sequence }) => ({ peer: sequence === 1 ? 'node:2' : 'node:1' })).buildMany(2)
  expect(() => run.plan(cycle)).toThrow('node:1 -> node:2 -> node:1')
})

test('plans a snapshot and rejects ambiguous keys and mismatched reference targets', () => {
  const writer = { key: 'writer', model: 'author', data: { name: 'Original' } }
  const story = { key: 'story', model: 'article', data: { title: 'Title', author: 'writer' } }
  const run = factories({ seed: 1, now })
  run.define(author, () => writer.data)
  run.define(article, () => story.data)
  const plan = run.plan([story, writer])
  writer.data.name = 'Edited'
  story.data.author = 'story'
  expect(plan[0]!.resolve(new Map()).data.name).toBe('Original')
  expect(plan[1]!.resolve(new Map([['writer', 'saved']])).data.author).toBe('saved')
  expect(() => run.plan([story, writer])).toThrow('Unresolved author fixture at story.author')
  expect(() => run.plan([writer, writer])).toThrow('duplicate fixture key')
  expect(() => run.define({ ...author }, () => writer.data)).toThrow('Conflicting fixture model')
  expect(() => factories({ seed: 1, now }).plan([writer])).toThrow('Unknown fixture model')
})

test('plans required children and defaults without running field initializers', () => {
  const run = factories({ seed: 1, now })
  const book = Model({ name: 'book', schema: {
    title: text(),
    label: text({ defaultFrom: 'title' }),
    note: text({ defaultValue: () => { throw new Error('unexpected initializer') } }),
    credits: reference('author', { many: true, fields: { role: text() } }),
  } })
  const writer = run.define(author, () => ({ name: 'Example' })).build()
  const record = run.define(book, () => ({
    title: 'Title', credits: [{ target: writer.key, metadata: { role: 'editor' } }],
  })).build()
  expect(run.plan([writer, record])).toHaveLength(2)
  expect(() => run.plan([{ ...writer, data: {} }])).toThrow('author:1.name')
  expect(() => run.plan([{ ...writer, data: { name: null } }])).toThrow('author:1.name')
  expect(() => run.plan([writer, { ...record, data: {
    title: 'Title', credits: [{ target: writer.key, metadata: {} }],
  } }])).toThrow('book:1.credits[0].metadata.role')
})
