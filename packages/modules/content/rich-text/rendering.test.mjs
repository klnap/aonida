import { expect, test } from 'vite-plus/test'
import {
  defaultRichTextLimits,
  prepareRichTextRendering,
  renderRichTextToHTML as html,
  richTextToPlainText as plain,
  getRichTextExtensions,
  validateRichText,
  validateAndNormalizeRichText,
  RichTextValidationError,
} from './index.js'

const doc = (...content) => ({ type: 'doc', content })
const text = (text, marks = []) => ({ type: 'text', text, marks })
const paragraph = (...content) => ({ type: 'paragraph', content })
const imageRef = { model: 'photos', assetId: 'doc_01arz3ndektsv4rrffq69g5fav' }
const clipRef = { ...imageRef, model: 'clips' }
const image = { url: '/cover.png', width: 320, height: 180 }
const media = (usage, asset, type = 'mediaImage') => ({ type, attrs: { usage, asset } })
const link = (href) => ({ type: 'link', attrs: { href } })

test('public rendering retains authored anchors and escapes text without mutating editorial JSON', () => {
  const value = {
    ...doc(
      { type: 'heading', attrs: { level: 2, anchor: 'start' }, content: [text('A & B')] },
      { type: 'heading', attrs: { level: 3 }, content: [text('No anchor')] },
      paragraph(text('<example>')),
    ),
    toc: [{ id: 'wrong', text: 'not content' }],
  }
  const before = structuredClone(value)
  const output = html(value, { idPrefix: 'article' })
  expect(output).toContain('id="article-start"')
  expect(output).not.toContain('no-anchor')
  expect(output).not.toContain('wrong')
  expect(output).toContain('A &amp; B')
  expect(output).toContain('&lt;example&gt;')
  expect(plain(value)).toBe('A & B\nNo anchor\n<example>')
  expect(value).toEqual(before)
  expect(() => html(value, { idPrefix: 'not valid' })).toThrow(TypeError)
  expect(html(doc())).toBe('')
  expect(plain(doc())).toBe('')
})

test('identity links resolve only to safe destinations and never replace the editorial text', () => {
  const ref = 'cms:ref/articles/' + imageRef.assetId
  const value = doc(paragraph(text('Read', [link(ref)])))
  const targets = []
  const rendered = html(value, {
    resolveLink: (target) => {
      targets.push(target)
      return '/read'
    },
  })
  expect(targets).toEqual([{ model: 'articles', id: imageRef.assetId }])
  expect(rendered).toContain('href="/read"')
  for (const href of [undefined, ref, '//other.example', 'data:text/plain,wrong']) {
    const output = html(value, { resolveLink: () => href })
    expect(output).not.toContain('href=')
    expect(output).toContain('Read')
  }
  expect(plain(value)).toBe('Read')
  expect(() => html(doc(paragraph(text('No', [link('//other.example')]))))).toThrow()
})

test('embedded media is scoped by model and id with independent poster and consumer resolution', () => {
  const video = { url: 'https://example.test/clip.mp4', width: 640, height: 360, poster: image }
  const value = doc(
    media({ ...clipRef, poster: imageRef, caption: 'A & B' }, video, 'mediaVideo'),
    media({ ...imageRef, alt: 'Portrait' }, image),
  )
  const before = structuredClone(value)
  const output = html(value)
  expect(output).toContain('src="' + video.url + '"')
  expect(output.match(/src="\/cover.png"/g)).toHaveLength(2)
  expect(output).toContain('alt="Portrait"')
  expect(output).toContain('A &amp; B')
  const override = html(value, {
    resolveMedia: (ref) =>
      ref.model === 'photos' ? { ...image, kind: 'image', url: '/override.png' } : undefined,
  })
  expect(override).toContain(video.url)
  expect(override).not.toContain(image.url)
  expect(override.match(/\/override.png/g)).toHaveLength(2)
  expect(value).toEqual(before)
  expect(prepareRichTextRendering(value).document.content[0].attrs).not.toHaveProperty('asset')
})

test('unsafe or incomplete public assets fall back to the caption and cannot cross documents', () => {
  const render = (asset) => html(doc(media({ ...imageRef, caption: 'Unavailable' }, asset)))
  expect(render(image)).toContain(image.url)
  for (const asset of [
    null,
    [],
    {},
    ...[
      '',
      '//other.example/path',
      'relative',
      'data:,test',
      'https://user@example.test/photo',
      '/bad path',
      '/bad\\path',
    ].map((url) => ({ ...image, url })),
    ...[-1, 0, Infinity, NaN, 1000001].flatMap((n) => [
      { ...image, width: n },
      { ...image, height: n },
    ]),
  ]) {
    const result = render(asset)
    expect(result).not.toContain('src=')
    expect(result).toContain('Unavailable')
  }
  expect(render({ ...image, width: 1000000 })).toContain(image.url)
})

test('render preparation rejects cycles and excessive depth while allowing shared subtrees', () => {
  const shared = paragraph(text('Repeated'))
  expect(plain(doc(shared, shared))).toBe('Repeated\nRepeated')
  const cycle = doc()
  cycle.content.push(cycle)
  expect(() => html(cycle)).toThrow(TypeError)
  const deep = Array.from({ length: defaultRichTextLimits.maxDepth + 1 }).reduce(
    (value) => [value],
    shared,
  )
  expect(() => prepareRichTextRendering(deep)).toThrow(RangeError)
  expect(() =>
    prepareRichTextRendering(
      doc(...Array(defaultRichTextLimits.maxNodes).fill({ type: 'paragraph' })),
    ),
  ).toThrow(RangeError)
})

test('canonical validation assigns distinct node identities without changing the input', () => {
  const source = doc(paragraph(text('One')), paragraph(text('Two')))
  const extensions = getRichTextExtensions()
  const validated = validateRichText(source, extensions)
  const ids = validated.content.map((node) => node.attrs.id)
  expect(new Set(ids).size).toBe(2)
  expect(validateRichText(validated, extensions)).toEqual(validated)
  expect(source.content[0]).not.toHaveProperty('attrs')
  expect(() => validateRichText({ ...source, toc: [] }, extensions)).toThrow()
})

test('stable nested row and text-block identities stay attached to duplicate text after rows move', () => {
  const row = () => ({
    type: 'tableRow',
    content: [{
      type: 'tableCell',
      content: [paragraph(text('Opis historyczny z 1923 roku.'))],
    }],
  })
  const source = doc({
    type: 'table',
    content: [row(), row()],
  })
  const extensions = getRichTextExtensions()
  const validated = validateRichText(source, extensions)
  const rows = validated.content[0].content
  const targetRow = rows[1]
  const targetCell = targetRow.content[0]
  const targetBlock = targetCell.content[0]
  const target = {
    rowId: targetRow.attrs.id,
    cellId: targetCell.attrs.id,
    blockId: targetBlock.attrs.id,
  }
  const reordered = structuredClone(validated)
  reordered.content[0].content.reverse()

  const movedRows = validateRichText(reordered, extensions).content[0].content
  const movedTargetRow = movedRows.find((row) => row.attrs.id === target.rowId)
  const movedTargetCell = movedTargetRow.content[0]
  const movedTargetBlock = movedTargetCell.content[0]
  expect({
    rowId: movedTargetRow.attrs.id,
    cellId: movedTargetCell.attrs.id,
    blockId: movedTargetBlock.attrs.id,
    text: movedTargetBlock.content[0].text,
  }).toEqual({ ...target, text: 'Opis historyczny z 1923 roku.' })
})

const bytes = (value) => Buffer.byteLength(JSON.stringify(value))
const validate = (value, maxBytes, normalizeIds = false) =>
  validateAndNormalizeRichText(value, getRichTextExtensions(), {
    normalizeIds,
    limits: { maxBytes },
  })

test('the serialized UTF-8 byte limit accepts exact-size documents and rejects the next byte', () => {
  for (const sample of ['Zażółć', '東京', '🪷', '"quoted"\nline']) {
    const source = doc(paragraph(text(sample)))
    const size = bytes(source)
    expect(validate(source, size)).toEqual(source)
    expect(() => validate(source, size - 1)).toThrow(RichTextValidationError)
  }
})

test('normalization must not persist a document that exceeds the byte limit after stable IDs are assigned', () => {
  const source = doc(paragraph(text('One')), paragraph(text('Two')))
  const size = bytes(validate(source, 10000, true))
  expect(() => validate(source, size - 1, true)).toThrow(RichTextValidationError)
  const result = validate(source, size, true)
  expect(bytes(result)).toBe(size)
  expect(validate(result, size, true)).toEqual(result)
})

test('normalized heading anchors share the same byte budget as the document', () => {
  const value = doc({
    type: 'heading',
    attrs: { level: 2 },
    content: [text('A long heading that needs an anchor')],
  })
  const apply = (maxBytes) =>
    validateAndNormalizeRichText(value, getRichTextExtensions(), {
      normalizeAnchors: true,
      limits: { maxBytes },
    })
  const size = bytes(apply(10000))
  expect(() => apply(size - 1)).toThrow(RichTextValidationError)
  expect(bytes(apply(size))).toBe(size)
})

test('field policy counts visible ProseMirror text across marks and blocks', () => {
  const extensions = getRichTextExtensions()
  const validate = (value, constraints, complete = true) => validateAndNormalizeRichText(value, extensions, { constraints, complete })
  const value = doc(paragraph(text('ab', [link('https://example.com/long/path')]), text('cd')), paragraph(text('ef')))
  expect(plain(value)).toBe('abcd\nef')
  expect(validate(value, { minWords: 2, maxWords: 2, minLength: 7, maxLength: 7 })).toEqual(value)
  expect(() => validate(value, { maxLength: 6 }, false)).toThrow(/length/)
  expect(() => validate(value, { minWords: 3 })).toThrow(/Word count/)
  expect(validate(value, { minWords: 3 }, false)).toEqual(value)
  expect(() => validate(value, { allowedMarks: [] })).toThrow(/Mark/)
  expect(() => validate(value, { allowedNodes: ['text'] })).toThrow(/Node/)
  expect(() => validate(value, { linkProtocols: ['cms'] })).toThrow(/protocol/)
  const heading = doc({ type: 'heading', attrs: { level: 2 }, content: [text('Hello')] })
  expect(() => validate(heading, { headingLevels: [3] })).toThrow(/Heading/)
  expect(validate(heading, { headingLevels: [2] })).toEqual(heading)
})
