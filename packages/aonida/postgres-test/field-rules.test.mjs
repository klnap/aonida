import { expect, test } from 'vite-plus/test'
import {
  Model,
  text,
  textarea,
  boolean,
  decimal,
  integer,
  array,
  group,
  blocks,
} from '../src/models/declarations.js'
import { customScenario } from './testing/management.mjs'

test('native rules validate nested paths, normalize only writes and preserve null and omission', async () => {
  const model = 'invoice'
  const invoice = Model({
    name: model,
    localization: false,
    schema: {
      title: text()
        .trim()
        .min(1)
        .max(64)
        .regex(/^[A-Z]/)
        .transform((s) => s + '!'),
      note: textarea().optional(),
      code: text()
        .min(3)
        .transform((value) => value.slice(0, 1))
        .refine((value) => value.length === 1)
        .optional(),
      subtitle: text().nullable(),
      price: decimal().optional(),
      paid: boolean().default(false),
      lines: array({
        fields: {
          count: integer()
            .min(1)
            .refine(async (n) => n !== 13),
        },
      }),
    },
  })
  await customScenario([invoice], async ({ services: { api } }) => {
    const data = { title: '  Example ', subtitle: null, lines: [{ count: 2 }] }
    const create = (changes) => api.create({ model, data: { ...data, ...changes } })
    await expect(create({ title: 'lowercase' })).rejects.toMatchObject({
      validation: { path: 'document.title' },
    })
    await expect(create({ lines: [{ count: 2 }, { count: 13 }] })).rejects.toMatchObject({
      validation: { path: 'document.lines[1].count' },
    })
    await expect(create({ note: null })).rejects.toMatchObject({
      validation: { path: 'document.note' },
    })
    await expect(create({ code: 'a' })).rejects.toMatchObject({
      validation: { path: 'document.code' },
    })
    const record = await create({ code: 'abc' })
    expect(record).toMatchObject({ code: 'a', title: 'Example!', subtitle: null, paid: false })
    const key = { model, id: record.id }
    await api.update({ ...key, expectedVersion: 1, data: { paid: true } })
    expect(await api.findById(key)).toMatchObject({
      code: 'a',
      title: 'Example!',
      subtitle: null,
      paid: true,
    })
  })
}, 30000)

test('omitted drafts and validated optional SQL columns stay editable after a round trip', async () => {
  const { z } = await import('zod')
  const model = 'contract'
  const contract = Model({
    name: model,
    localization: false,
    lifecycle: { drafts: true },
    schema: {
      title: text().min(2),
      note: text({ required: false, validate: z.string().min(2) }),
      paid: boolean().default(false),
    },
  })
  await customScenario([contract], async ({ services: { api } }) => {
    const { id } = await api.create({ model, data: {} })
    const key = { model, id, expectedVersion: 1 }
    await expect(api.update({ ...key, data: { note: null } })).rejects.toMatchObject({
      validation: { path: 'document.note' },
    })
    await expect(api.update({ ...key, data: { paid: true } })).resolves.toMatchObject({
      paid: true,
    })
    await expect(api.publish({ ...key, expectedVersion: 2 })).rejects.toThrow()
    await expect(
      api.update({ ...key, expectedVersion: 2, data: { title: 'Ready' } }),
    ).resolves.toMatchObject({ title: 'Ready' })
  })
}, 30000)

test('complete records reject nulls and incomplete replacement rows on partial updates', async () => {
  const model = 'shipment'
  const shipment = Model({
    name: model,
    localization: false,
    schema: {
      code: text({ maxLength: 10 }),
      address: group({ fields: { city: text(), street: text() } }),
      lines: array({ fields: { count: integer() } }),
      notes: blocks({ blocks: [{ id: 'notice', fields: { label: text() } }] }),
    },
  })
  await customScenario([shipment], async ({ services: { api } }) => {
    const data = { code: 'A', address: { city: 'Paris', street: 'Main' }, lines: [], notes: [] }
    const { id } = await api.create({ model, data })
    const key = { model, id, expectedVersion: 1 }
    for (const [patch, path] of [
      [{ code: null }, 'document.code'],
      [{ lines: [{}] }, 'document.lines[0].count'],
      [{ notes: [{ type: 'notice' }] }, 'document.notes[0].label'],
    ]) {
      await expect(api.update({ ...key, data: patch })).rejects.toMatchObject({
        validation: { path, reason: 'required' },
      })
    }
    await expect(api.findById({ model, id })).resolves.toMatchObject(data)
    await expect(
      api.update({ ...key, data: { address: { city: 'Warsaw' } } }),
    ).resolves.toMatchObject({
      address: { city: 'Warsaw', street: 'Main' },
    })
  })
}, 30000)

test('model validation requires missing inputs on writes without drafts', async () => {
  const { z } = await import('zod')
  const model = 'receipt'
  const receipt = Model({
    name: model,
    localization: false,
    schema: { code: text().optional() },
    validate: z.object({ code: z.string() }),
  })
  await customScenario([receipt], async ({ services: { api } }) => {
    await expect(api.create({ model, data: {} })).rejects.toMatchObject({
      validation: { path: 'document.code' },
    })
  })
}, 30000)

test('required group children retain their own presence contract', async () => {
  const model = 'packageLabel'
  const label = Model({
    name: model,
    localization: false,
    schema: {
      code: text(),
      address: group({ required: false, fields: { street: text(), city: text() } }),
    },
  })
  await customScenario([label], async ({ services: { api } }) => {
    for (const data of [{ code: 'A' }, { code: 'B', address: { city: 'Rome' } }]) {
      await expect(api.create({ model, data })).rejects.toMatchObject({
        validation: { path: 'document.address.street' },
      })
    }
  })
}, 30000)

test('publication distinguishes an omitted required nullable value from a supplied null', async () => {
  const model = 'catalogEntry'
  const entry = Model({
    name: model,
    localization: false,
    lifecycle: { drafts: true },
    schema: { code: text(), note: text().nullable(), comment: text().optional() },
  })
  await customScenario([entry], async ({ services: { api } }) => {
    const { id } = await api.create({ model, data: { code: 'A' } })
    const key = { model, id, expectedVersion: 1 }
    await expect(api.publish(key)).rejects.toMatchObject({ code: 'PUBLICATION_VALIDATION_ERROR' })
    await api.update({ ...key, data: { note: null } })
    await expect(api.publish({ ...key, expectedVersion: 2 })).resolves.toMatchObject({ note: null })
  })
}, 30000)

test('localized presence survives unrelated edits inside a required group', async () => {
  const model = 'productSheet'
  const sheet = Model({
    name: model,
    lifecycle: { drafts: true, revisions: true },
    schema: { name: text(), details: group({ fields: { note: text().nullable() } }) },
  })
  await customScenario([sheet], async ({ services: { api } }) => {
    const { id } = await api.create({ model, locale: 'en', data: { name: 'Initial' } })
    const key = { model, id, locale: 'en' }
    const updated = await api.update({ ...key, expectedVersion: 1, data: { name: 'Edited' } })
    await expect(api.publish({ ...key, expectedVersion: updated.version })).rejects.toMatchObject({
      code: 'PUBLICATION_VALIDATION_ERROR',
      issues: [expect.objectContaining({ field: 'details', locale: 'en', scope: 'localized', code: 'REQUIRED_FIELD' })],
    })
    await expect(api.findById({ ...key, stage: 'published' })).resolves.toBeNull()
    await expect(api.findById(key)).resolves.toMatchObject({ name: 'Edited', version: updated.version })
    const supplied = await api.update({
      ...key,
      expectedVersion: updated.version,
      data: { details: { note: null } },
    })
    await expect(api.publish({ ...key, expectedVersion: supplied.version })).resolves.toMatchObject(
      {
        details: { note: null },
      },
    )
  })
}, 30000)

test('nested row identities cannot move across their owning block', async () => {
  const model = 'handbook'
  const book = Model({
    name: model,
    localization: false,
    schema: {
      chapters: blocks({
        blocks: [{ id: 'chapter', fields: { lines: array({ fields: { label: text() } }) } }],
      }),
    },
  })
  await customScenario([book], async ({ services: { api } }) => {
    const chapters = ['Alpha', 'Beta'].map((label) => ({ type: 'chapter', lines: [{ label }] }))
    const saved = await api.create({ model, data: { chapters } })
    const [first, second] = saved.chapters
    const key = { model, id: saved.id, expectedVersion: saved.version }
    const change = (chapters) => api.update({ ...key, data: { chapters } })
    await expect(change([{ ...first, lines: second.lines }, second])).rejects.toMatchObject({
      code: 'INVALID_OPERATION',
    })
    await expect(change([{ type: 'chapter', lines: first.lines }])).rejects.toMatchObject({
      code: 'INVALID_OPERATION',
    })
    await expect(change([second, first])).resolves.toMatchObject({ chapters: [second, first] })
  })
}, 30000)
