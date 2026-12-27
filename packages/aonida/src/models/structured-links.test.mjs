import { expect, test } from 'vite-plus/test'
import { link, Model, text } from './declarations.js'
import { compileAppSchema } from '../application/app-services.js'
import { validateValue } from '../../../modules/content/validation.js'
import { inspectReferences } from '../../../modules/content/references.js'

function page(options) {
  return compileAppSchema({ models: [
    Model({ name: 'assets', localization: 'none', upload: true, schema: { title: text({ required: false }) } }),
    Model({ name: 'article', schema: { title: text({ required: false }) } }),
    Model({ name: 'page', schema: { cta: link(options) } }),
  ] }).models.find(model => model.id === 'page')
}
const parse = (model, href, attributes = {}) => validateValue(model.fields[0], { href, ...attributes }, 'document.cta', { complete: true, defaults: false })
const id = 'article_01m9qxh9chen8t6p536wzprsvs'
test('simple links stay scalar and structured links enforce attribute and destination lists', () => {
  expect(link({ label: 'Address' })).toEqual({ type: 'link', label: 'Address' })
  const model = page({ types: ['internal', 'external', 'anchor', 'email', 'telephone'], models: ['article'], label: true, rel: true, target: true })
  const href = 'cms:ref/article/' + id
  const attributes = { label: 'Read more', target: '_blank', rel: 'noopener' }
  const cta = parse(model, href, attributes)
  expect(cta).toEqual({ href, ...attributes })
  expect(inspectReferences(model, { cta }, new Set(['assets']), new Set()).references).toMatchObject([{ model: 'article', id, path: 'cta.href' }])
  for (const address of ['#title', 'mailto:info@example.org', 'tel:+442079460018', 'https://example.org'])
    expect(parse(model, address).href).toBe(address)
  for (const bad of ['cms:ref/page/' + id, 'cms:ref/assets/' + id, '//example.org', 'https://me@example.org', 'javascript:alert(1)', 'tel:123'])
    expect(() => parse(model, bad)).toThrow()
  expect(() => parse(model, href, { rel: 'opener' })).toThrow()
})
test('media references require the media destination and model configuration is checked at boot', () => {
  const model = page({ types: ['media'] })
  expect(parse(model, 'cms:ref/assets/' + id).href).toContain('assets')
  expect(() => parse(model, 'cms:ref/article/' + id)).toThrow()
  expect(() => page({ types: ['internal'], models: ['unknown'] })).toThrow()
  expect(() => page({ types: ['media'], models: ['article'] })).toThrow()
})
