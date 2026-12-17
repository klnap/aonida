import { expect, test } from 'vite-plus/test'
import { compileAppSchema } from '../application/app-services.js'

const text = (name, defaultFrom) => ({
  name,
  type: 'text',
  ...(defaultFrom ? { defaultFrom } : {}),
})
const choice = (field) => ({
  name: 'city',
  type: 'select',
  optionsFrom: { field, choices: { pl: [{ label: 'Warsaw', value: 'warsaw' }] } },
})
const model = { id: 'notices', localization: 'none', fields: [text('title')] }
const profile = (userFields, blocks = []) =>
  compileAppSchema({
    models: [model],
    accessManagement: { userFields },
    modules: [{ name: 'people', blocks }],
  })
const content = (fields) => compileAppSchema({ models: [{ ...model, fields }] })
const invalid = expect.objectContaining({ code: 'INVALID_FIELD' })
const group = (fields) => ({ name: 'details', type: 'group', fields })

test('user profiles and content reject the same missing, incompatible and cyclic sibling dependencies', () => {
  for (const fields of [
    [text('display', 'missing')],
    [text('initial', 'display'), text('display', 'initial')],
    [{ name: 'age', type: 'number' }, text('display', 'age')],
    [group([choice('missing')])],
    [group([text('display', 'outside')]), text('outside')],
    [group([text('country')]), choice('details')],
  ]) {
    expect(() => content(fields)).toThrow(invalid)
    expect.soft(() => profile(fields)).toThrow(invalid)
  }
  expect(() =>
    profile([group([text('country'), choice('country'), text('label', 'country')])]),
  ).not.toThrow()
})

test('profile storage rejects document-backed fields even through registered block references', () => {
  const sections = { name: 'sections', type: 'blocks', blocks: ['details'] }
  for (const field of [
    { name: 'owner', type: 'relationship', relationTo: 'notices' },
    { name: 'key', type: 'identifier', from: 'title' },
  ]) {
    expect(() =>
      profile([sections], [{ id: 'details', fields: [text('title'), group([field])] }]),
    ).toThrow(invalid)
  }
  expect(() => profile([sections])).toThrow(invalid)
  expect(() => profile([sections], [{ id: 'details', fields: [sections] }])).toThrow(invalid)
  expect(() => profile([sections], [{ id: 'details', fields: [text('title')] }])).not.toThrow()
  expect(() => profile([text('alias'), text('alias')])).toThrow(
    expect.objectContaining({ code: 'DUPLICATE_FIELD' }),
  )
})
