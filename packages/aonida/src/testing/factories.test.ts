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
