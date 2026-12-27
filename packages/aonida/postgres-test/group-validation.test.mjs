import { expect, test } from 'vite-plus/test'
import { z } from 'zod'
import { Model, group, text } from '../src/models/declarations.js'
import { customScenario } from './testing/management.mjs'

const model = 'leaflets'
function declaration(single = false, access) {
  return Model({ singleton: Boolean(single),
    name: model,
    ...(access ? { access } : {}),
    localization: 'field',
    lifecycle: { drafts: true, revisions: true },
    schema: {
      info: group({
        required: false,
        fields: { code: text({ required: false, localized: false }), label: text({ required: false, localized: true }) },
      }),
    },
    validate: z
      .object({ info: z.object({ code: z.string(), label: z.string() }) })
      .superRefine(({ info }, ctx) => {
        if (info.code === info.label)
          ctx.addIssue({
            code: 'custom',
            path: ['info', 'label'],
            message: 'Label must differ from the code.',
          })
      }),
  })
}
const invalid = {
  code: 'VALIDATION_FAILED',
  validationIssues: [{ path: 'document.info.label', message: 'Label must differ from the code.' }],
}
const input = (label) => ({ model, locale: 'en', data: { info: { code: 'ABC', label } } })

test(
  'collection creation evaluates model rules against both halves of a localized group',
  () =>
    customScenario([declaration()], async ({ services: { api } }) => {
      await expect(api.create(input('ABC'))).rejects.toMatchObject(invalid)
      expect(await api.count({ model, locale: 'en' })).toBe(0)
      expect(await api.create(input('Brochure'))).toMatchObject(input('Brochure').data)
    }),
  60000,
)

test(
  'singleton creation rejects cross-scope group violations before allocating a record',
  () =>
    customScenario([declaration(true)], async ({ services: { api } }) => {
      await expect(api.update(input('ABC'))).rejects.toMatchObject(invalid)
      expect(await api.get({ model, locale: 'en' })).toBeNull()
      expect(await api.update(input('Brochure'))).toMatchObject(input('Brochure').data)
    }),
  60000,
)

test(
  'translation creation validates against the persisted shared child without consuming a version on rejection',
  () =>
    customScenario([declaration()], async ({ services: { api } }) => {
      const original = await api.create(input('Brochure'))
      const identity = { model, id: original.id }
      const add = (label) =>
        api.createLocale({
          ...identity,
          locale: 'pl',
          expectedVersion: original.version,
          data: { info: { label } },
        })
      await expect(add('ABC')).rejects.toMatchObject(invalid)
      expect(await api.findById({ ...identity, locale: 'pl' })).toBeNull()
      expect(await api.findById({ ...identity, locale: 'en' })).toMatchObject(original)
      expect(await add('Ulotka')).toMatchObject({
        info: { code: 'ABC', label: 'Ulotka' },
        version: original.version + 1,
      })
    }),
  60000,
)

test(
  'publication maps missing nested rule inputs to the correct scope and preserves incomplete drafts',
  () =>
    customScenario([declaration()], async ({ services: { api } }) => {
      for (const [info, field, scope] of [
        [{ code: 'ABC' }, 'info.label', 'localized'],
        [{ label: 'Title' }, 'info.code', 'shared'],
      ]) {
        const draft = await api.create({ model, locale: 'en', data: { info } })
        const identity = { model, id: draft.id, locale: 'en' }
        await expect(
          api.publish({ ...identity, expectedVersion: draft.version, includeShared: true }),
        ).rejects.toMatchObject({
          code: 'PUBLICATION_VALIDATION_ERROR',
          issues: [
            {
              documentId: draft.id,
              field,
              scope,
              ...(scope === 'localized' ? { locale: 'en' } : {}),
              validation: { path: field },
            },
          ],
        })
        expect(await api.findById(identity)).toMatchObject(draft)
        expect(await api.findById({ ...identity, stage: 'published' })).toBeNull()
      }
    }),
  60000,
)

test('record policy sees shared and translated group children on creation and translation', () => {
  const access = {
    create: ({ data }) => !(data.info?.code === 'ABC' && data.info?.label === 'Restricted'),
  }
  return customScenario([declaration(false, access)], async ({ services: { api } }) => {
    await expect(api.create(input('Restricted'))).rejects.toMatchObject({
      code: 'RECORD_ACCESS_DENIED',
    })
    expect(await api.count({ model, locale: 'en' })).toBe(0)
    const { id, version } = await api.create(input('Public'))
    const identity = { model, id, locale: 'pl' }
    await expect(
      api.createLocale({
        ...identity,
        expectedVersion: version,
        data: { info: { label: 'Restricted' } },
      }),
    ).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    expect(await api.findById(identity)).toBeNull()
    expect(
      await api.createLocale({
        ...identity,
        expectedVersion: version,
        data: { info: { label: 'Publiczne' } },
      }),
    ).toMatchObject({ info: { code: 'ABC', label: 'Publiczne' } })
  })
}, 60000)

test('unexpected validation failures block publication without exposing the cause or changing the draft', () => {
  let unavailable = false
  const rules = z.object({ title: z.string() }).superRefine(() => {
    if (unavailable) throw new Error('private validation detail')
  })
  const item = Model({
    name: 'bulletins',
    localization: 'field',
    lifecycle: { drafts: true, revisions: true },
    schema: { title: text({ required: false, localized: true }) },
    validate: rules,
  })
  return customScenario([item], async ({ services: { api }, request }) => {
    const model = 'bulletins'
    const draft = await api.create({ model, locale: 'en', data: { title: 'Ready' } })
    const identity = { model, id: draft.id, locale: 'en' }
    const path = 'models/' + model + '/documents/' + draft.id
    const before = await api.findById(identity)
    unavailable = true
    const { impact } = await request(path + '/impact?operation=publish&locale=en')
    expect(impact).toMatchObject({
      status: 'blocked',
      issues: [{ field: '', scope: 'localized', locale: 'en', reason: 'SAVED_CONTENT_INVALID' }],
    })
    const input = { locale: 'en', expectedVersion: draft.version }
    const rejected = await request(path + '/publish', 'POST', input, 400)
    expect(rejected.error.code).toBe('PUBLICATION_VALIDATION_ERROR')
    expect(JSON.stringify({ impact, rejected })).not.toContain('private validation detail')
    expect(await api.findById({ ...identity, stage: 'published' })).toBeNull()
    expect(await api.findById(identity)).toEqual(before)
    unavailable = false
    await request(path + '/publish', 'POST', input)
    expect(await api.findById({ ...identity, stage: 'published' })).toMatchObject({
      title: 'Ready',
    })
  })
}, 30000)

test('revision restoration validates the effective draft against current shared values', async () => {
  const config = declaration()
  await customScenario([{ ...config, validate: ({ document }) => {
    expect(document.info).toBeDefined()
    return config.validate
  } }], async ({ services: { api } }) => {
    const draft = await api.create(input('Brochure'))
    const key = { model, id: draft.id, locale: 'en' }
    const original = (await api.findRevisions(key)).results[0]
    const edited = await api.update({ ...key, expectedVersion: draft.version, data: { info: { code: 'Brochure', label: 'New' } } })
    await expect(api.restoreRevision({ ...key, revisionId: original.id, expectedVersion: edited.version })).rejects.toMatchObject(invalid)
    expect(await api.findById({ ...key, stage: 'draft' })).toMatchObject({ version: edited.version, info: { label: 'New' } })
  })
}, 60000)

test('normalizes submitted text once before Zod and preserves it on unrelated updates', async () => {
  let calls = 0
  const config = Model({
    name: model,
    localization: 'none',
    schema: {
      sku: text({
        required: false,
        trim: true, unicode: 'NFC', case: 'upper', unique: true,
        normalize: value => { calls++; return value.replaceAll(' ', '-') },
        validate: z.string().regex(/^É-/),
      }),
      label: text({ required: false }),
    },
  })
  await customScenario([config], async ({ services: { api } }) => {
    const created = await api.create({ model, data: { sku: '  e\u0301 one  ' } })
    expect(created.sku).toBe('É-ONE')
    const edited = await api.update({ model, id: created.id, expectedVersion: created.version, data: { label: 'New' } })
    expect(edited.sku).toBe('É-ONE')
    expect(calls).toBe(1)
    await expect(api.create({ model, data: { sku: 45 } })).rejects.toMatchObject({ code: 'INVALID_OPERATION', validation: { reason: 'expectedText' } })
    expect(calls).toBe(1)
  })
}, 60000)

test('awaits each refinement once on effective writes and rolls back dependent failures', async () => {
  let calls = 0
  const config = Model({
    name: model, localization: 'none',
    schema: {
      code: text({ required: false, validate: ({ schema, document }) => schema.refine(async value => {
        calls++
        return value !== document.title
      }, 'Use a distinct code') }),
      title: text({ required: false, validate: z.string().refine(async value => value !== 'reserved') }),
    },
    validate: ({ schema }) => schema.refine(async value => value.title !== 'blocked'),
  })
  await customScenario([config], async ({ services: { api } }) => {
    const created = await api.create({ model, data: { code: 'A', title: 'B' } })
    expect(calls).toBe(1)
    const update = title => api.update({ model, id: created.id, expectedVersion: created.version, data: { title } })
    await expect(update('A')).rejects.toMatchObject({ validation: { path: 'document.code' } })
    await expect(update('reserved')).rejects.toMatchObject({ validation: { path: 'document.title' } })
    await expect(update('blocked')).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    expect(await update('C')).toMatchObject({ title: 'C', code: 'A', version: created.version + 1 })
    expect(calls).toBe(5)
  })
}, 60000)

test('resolves default dependencies once, normalizes before immutable checks and rejects revision rollback', async () => {
  let calls = 0
  const config = Model({
    name: model, localization: 'none', lifecycle: { drafts: true, revisions: true },
    schema: {
      copied: text({ required: false, defaultFrom: 'source' }),
      source: text({ required: false, defaultFrom: 'name' }),
      name: text({ required: false, defaultValue: ({ model }) => { calls++; return model } }),
      code: text({ required: false, immutable: true, case: 'upper', trim: true }),
    },
  })
  await customScenario([config], async ({ services: { api } }) => {
    const created = await api.create({ model, data: { code: null } })
    expect(created).toMatchObject({ name: model, source: model, copied: model, code: null })
    const key = { model, id: created.id }
    const original = (await api.findRevisions(key)).results[0]
    const assigned = await api.update({ ...key, expectedVersion: created.version, data: { code: ' x ' } })
    expect(assigned.code).toBe('X')
    const latest = { ...key, expectedVersion: assigned.version }
    const failure = { code: 'VALIDATION_FAILED', validation: { path: 'document.code' } }
    await expect(api.update({ ...latest, data: { code: 'Y' } })).rejects.toMatchObject(failure)
    await expect(api.update({ ...latest, data: { code: null } })).rejects.toMatchObject(failure)
    await expect(api.restoreRevision({ ...latest, revisionId: original.id })).rejects.toMatchObject(failure)
    expect(await api.update({ ...latest, data: { code: 'x', name: 'changed' } })).toMatchObject({ code: 'X', copied: model })
    expect(calls).toBe(1)
  })
}, 60000)

test('conditional requirements see the effective document and conditional read-only remains presentation only', async () => {
  const company = { and: [{ field: 'kind', equals: 'company' }, { not: { field: 'country', notIn: ['PL', 'CZ'] } }] }
  const config = Model({
    name: model, localization: 'none', lifecycle: { drafts: false, revisions: true },
    schema: {
      kind: text({ required: false }), country: text({ required: false }),
      tax: text({ required: company, dashboard: { condition: company, readOnly: company } }),
      description: text({ required: ({ document }) => document.kind === 'other' }),
    },
  })
  await customScenario([config], async ({ services: { api } }) => {
    const created = await api.create({ model, data: { kind: 'individual', country: 'PL' } })
    const key = { model, id: created.id, expectedVersion: created.version }
    const change = data => api.update({ ...key, data })
    await expect(change({ kind: 'company' })).rejects.toMatchObject({ validation: { path: 'document.tax', reason: 'required' } })
    await expect(change({ kind: 'other' })).rejects.toMatchObject({ validation: { path: 'document.description', reason: 'required' } })
    const updated = await change({ kind: 'company', tax: 'CODE' })
    expect(updated.tax).toBe('CODE')
    expect(await api.update({ ...key, expectedVersion: updated.version, data: { kind: 'individual' } })).toMatchObject({ tax: 'CODE' })
  })
}, 60000)
