import { compileSort, compileWhere } from '../../../modules/content/query.js'
import { expect, test } from 'vite-plus/test'
import { compileAppSchema } from '../application/app-services.js'
import { diffContent } from '../../../modules/content/diff.js'
import { executeImport, exportContent } from '../../../modules/content-transfer/content-transfer.js'
import { compileModelSearch } from '../../../modules/content/search.js'
import { validateCandidate } from './validation.js'

const privateField = { name: 'internalCode', type: 'text', sensitive: true }
const make = (extra = {}, fields = []) => compileAppSchema({ models: [{
  id: 'assets', localization: 'none',
  fields: [{ name: 'title', type: 'text' }, { ...privateField, ...extra }, ...fields],
}] }).models[0]

test('sensitive values remain available to writes without entering projections or diagnostics', async () => {
  const marker = 'private-test-marker'
  const model = make({ validate: ({ schema, warning }) => schema.refine(value => {
    warning(value)
    return false
  }, marker) })
  const data = { id: 'example', title: 'Public', internalCode: marker }
  const findings = []
  const error = await validateCandidate(model, data, 'create', undefined, undefined, { report: entry => findings.push(entry) }).catch(error => error)
  expect(error.validationIssues[0].path).toBe('document.internalCode')
  expect(error.cause).toBeUndefined()
  expect(JSON.stringify(error)).not.toContain(marker)
  expect(findings).toEqual([])
  expect(data.internalCode).toBe(marker)
  expect(JSON.stringify(diffContent(model, {}, data, { stage: 'draft' }))).not.toContain(marker)
  expect(exportContent(model, [data]).documents[0].data).toEqual({ title: 'Public' })
  expect(() => exportContent(model, [data], { fields: ['internalCode'] })).toThrow(/sensitive/i)
  expect(JSON.stringify(compileModelSearch(model, model.fields, [], true) ?? {})).not.toContain('internalCode')
})

test('incompatible declarations and derived projections fail at startup', () => {
  for (const options of [{ sensitive: 1 }, { trackChanges: true }, { defaultValue: 'literal' }, { content: { public: true } }]) {
    expect(() => make(options)).toThrow()
  }
  for (const field of [
    { type: 'text', defaultFrom: 'internalCode' },
    { type: 'slug', source: 'internalCode' },
    { type: 'text', required: { field: 'internalCode', exists: true } },
    { type: 'computed', resultType: 'string', expression: { op: 'field', path: 'internalCode' } },
  ]) expect(() => make({}, [{ ...field, name: 'exposed' }])).toThrow()
})

test('sensitive values cannot be probed by predicates, ordering or import', async () => {
  const model = make()
  expect(() => compileWhere(model, { internalCode: { eq: 'marker' } })).toThrow(/sensitive/i)
  expect(() => compileSort(model, '-internalCode')).toThrow(/sensitive/i)
  expect(compileSort(model, 'title')[0].path).toEqual(['title'])
  const result = await executeImport({}, { models: [model] }, {
    documents: [{ model: model.id, data: { internalCode: 'private-test-marker' } }],
  }, { mode: 'create' })
  expect(JSON.stringify(result)).toContain('Sensitive fields cannot be imported')
  expect(JSON.stringify(result)).not.toContain('private-test-marker')
})

test('conditional callbacks and option providers cannot observe sensitive siblings', async () => {
  const seen = []
  const observe = ({ document, parent }) => seen.push([document.internalCode, parent.internalCode])
  const model = make({}, [
    { type: 'text', name: 'reason', required: ({ data }, item) => { observe({ document: data, parent: item }); return false } },
    { type: 'select', name: 'city', dependsOn: ['title'], resolveOptions: context => { observe(context); return ['York'] } },
  ])
  const data = { internalCode: 'hidden', city: 'York', title: 'GB' }
  await validateCandidate(model, data, 'publish')
  expect(seen).toEqual([[undefined, undefined], [undefined, undefined]])
  expect(data.internalCode).toBe('hidden')
})

test('reference-bearing fields and nested sensitive leaves are rejected before writes', () => {
  for (const type of ['link', 'richText', 'polymorphicRelationship', 'userReference']) {
    expect(() => make({ type })).toThrow(/sensitive/i)
  }
  for (const type of ['group', 'array']) {
    expect(() => make({}, [{ name: 'nested', type, fields: [privateField] }])).toThrow(/root/i)
  }
  expect(() => make({}, [{ name: 'body', type: 'blocks', blocks: [{ id: 'item', fields: [privateField] }] }])).toThrow(/root/i)
})
