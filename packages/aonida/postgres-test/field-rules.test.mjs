import { expect, test } from 'vite-plus/test'
import {
  Model,
  text,
  textarea,
  boolean,
  decimal,
  integer,
  array,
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
