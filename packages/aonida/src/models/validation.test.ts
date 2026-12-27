import { text } from './declarations.js'
import { Module } from './types.js'
import { describe, expect, test } from 'vite-plus/test'
import { z } from 'zod'
import { compileAppSchema } from '../application/app-services.js'
import { ValidationError } from '../errors.js'
import { Job, parseJobInput } from '../../../modules/jobs/jobs.js'
import { validateCandidate, validateRules } from './validation.js'

describe('Zod-backed model rules', () => {
  test('uses the same structured validation contract for inferred Zod job input', () => {
    const job = Job({
      name: 'validation.check',
      input: z.object({ count: z.number().int().positive() }),
      run: async ({ input }) => ({ count: input.count }),
    })
    const registered = Module({ name: 'validation', jobs: [job] })
    expect(registered.jobs[0].input.parse({ count: 2 }).count).toBe(2)
    expect(parseJobInput(job, { count: 2 })).toEqual({ count: 2 })
    try { parseJobInput(job, { count: 0 }); throw new Error('Expected invalid job input.') }
    catch (error) {
      expect(error).toMatchObject({
        code: 'VALIDATION_FAILED',
        validation: { path: 'count', reason: 'invalid' },
        validationIssues: [{ path: 'count', code: 'too_small' }],
      })
    }
  })

  test('keeps requiredness separate from model cross-field refinements', () => {
    const rules = z.object({ startsAt: z.number().optional(), endsAt: z.number().optional() })
      .superRefine((value, context) => {
        if (value.startsAt !== undefined && value.endsAt !== undefined && value.endsAt < value.startsAt) {
          context.addIssue({ code: 'custom', path: ['endsAt'], message: 'End must be after start.' })
        }
      })

    expect(() => validateRules(rules, {}, 'document', true)).not.toThrow()
    try { validateRules(rules, { startsAt: 8, endsAt: 3 }, 'document', true); throw new Error('Expected model rule failure.') }
    catch (error) {
      expect(error).toBeInstanceOf(ValidationError)
      expect((error as ValidationError).validation).toMatchObject({ path: 'document.endsAt', literalMessage: 'End must be after start.' })
      expect((error as ValidationError).validationIssues).toEqual([{ path: 'document.endsAt', code: 'custom', message: 'End must be after start.' }])
    }
  })

  test('does not apply Zod object presence requirements to incomplete drafts', () => {
    const rules = z.object({ title: z.string() })
    expect(() => validateRules(rules, {}, 'document', true)).not.toThrow()
    expect(() => validateRules(rules, {}, 'document')).toThrow(ValidationError)
    expect(() => validateRules(rules, { title: 3 }, 'document', true)).toThrow(ValidationError)
  })

  test('preserves nested array coordinates without exposing rejected input values', () => {
    try {
      validateRules(z.object({ rows: z.array(z.object({ value: z.string().min(20) })) }), { rows: [{ value: 'sensitiveInput_89' }] }, 'document')
      throw new Error('Expected nested validation failure.')
    } catch (error) {
      const validation = error as ValidationError
      expect(validation.validationIssues).toEqual([{ path: 'document.rows[0].value', code: 'too_small', message: expect.any(String) }])
      expect(JSON.stringify(validation.validationIssues)).not.toContain('sensitiveInput_89')
    }
  })

  test('discards parsed output so transforms never rewrite stored values', () => {
    expect(() => validateRules(z.string().trim(), '  title  ', 'document.title')).not.toThrow()
  })

  test('keeps field and model Zod schemas server-only in compiled metadata', () => {
    const schema = compileAppSchema({ models: [{ id: 'articles', localization: 'none',
      validate: z.object({ title: z.string().optional() }),
      fields: [{ name: 'title', type: 'text', validate: z.string().min(2) }],
    }] })
    const model = schema.models[0]!
    expect(model.validate).toBeDefined()
    expect(model.fields[0]?.validate).toBeDefined()
    expect(JSON.stringify(model)).not.toContain('validate')
    expect(Object.keys(model.fields[0]!).includes('validate')).toBe(false)
  })
})

test('identical rule messages distinguish omitted draft fields from invalid supplied values', () => {
  const required = z.string({ error: 'Enter text.' })
  const rules = z.object({ rows: z.array(z.object({ label: required })) })
  for (const [rows, index] of [[[{}, { label: 17 }], 1], [[{ label: 17 }, {}], 0]] as const) {
    expect(() => validateRules(rules, { rows }, 'document', true)).toThrow(
      expect.objectContaining({ validationIssues: [
        { path: `document.rows[${index}].label`, code: 'invalid_type', message: 'Enter text.' },
      ] }),
    )
  }
})

test('the issue display limit cannot hide invalid supplied data behind omitted draft fields', () => {
  const rules = z.object({ rows: z.array(z.object({ label: z.string() })) })
  const rows = [...Array.from({ length: 50 }, () => ({})), { label: false }]
  expect(() => validateRules(rules, { rows }, 'document', true)).toThrow(
    expect.objectContaining({ validationIssues: [
      expect.objectContaining({ path: 'document.rows[50].label', code: 'invalid_type' }),
    ] }),
  )
  expect(() => validateRules(rules, { rows: rows.slice(0, 50) }, 'document', true)).not.toThrow()
})

test('rejects obsolete validation keys with an actionable diagnostic', () => {
  const legacy = { rules: z.string() }
  const field = { name: 'title', type: 'text' as const }
  const model = { id: 'article', localization: 'none' as const, fields: [field] }
  expect(() => compileAppSchema({ models: [{ ...model, ...legacy }] })).toThrow(/rules with validate/)
  expect(() => compileAppSchema({ models: [{ ...model, fields: [{ ...field, ...legacy }] }] })).toThrow(/rules with validate/)
})

test('isolates input from factory and refinement mutations and preserves nested issue paths', async () => {
  const data = { price: 4, item: { discount: 5 } }
  const model = compileAppSchema({ models: [{ id: 'products', localization: 'none', fields: [{ type: 'number', name: 'price' }] }] }).models[0]!
  await expect(validateCandidate({ ...model, validate: ({ schema, document }) => {
    expect(Object.isFrozen(document.item)).toBe(true)
    return schema.superRefine((value, context) => {
      Object.assign(value.item!, { discount: 1 })
      context.addIssue({ code: 'custom', path: ['item', 'discount'], message: 'Too high' })
    })
  } }, data, 'create')).rejects.toMatchObject({ validation: { path: 'document.item.discount' } })
  await expect(validateCandidate({ ...model, validate: z.any().transform(value => { value.item.discount = 0 }) }, data, 'create')).rejects.toThrow(/normalization/)
  expect(data.item.discount).toBe(5)
  await expect(validateCandidate({ ...model, validate: () => { throw new Error('confidential') } }, data, 'create')).rejects.toThrow(/must return a Zod schema/)
})

test('runs nested async refinements in order with root, row and previous values', async () => {
  const calls: string[] = []
  const model = compileAppSchema({ models: [{
    id: 'products', localization: 'none',
    fields: [{ type: 'array', name: 'items', fields: [{ name: 'code', ...text({
      validate: ({ schema, document, parent, previousDocument, path, operation }) => {
        calls.push(path)
        expect(operation).toBe('update')
        expect(previousDocument?.limit).toBe(5)
        return schema.refine(async value => value !== parent.name && document.limit === 2, 'Invalid code')
      },
    }) }] }],
  }] }).models[0]!
  const data = { limit: 2, items: [{ code: 'A', name: 'B' }, { code: 'C', name: 'C' }] }
  await expect(validateCandidate(model, data, 'update', undefined, { limit: 5 })).rejects.toMatchObject({
    validation: { path: 'document.items[1].code', literalMessage: 'Invalid code' },
  })
  expect(calls).toEqual(['document.items[0].code', 'document.items[1].code'])
})

test('bounds advisory messages and honors cancellation before a factory runs', async () => {
  const advice: string[] = []
  const model = compileAppSchema({ models: [{ id: 'notice', fields: [{ type: 'text', name: 'title' }],
    validate: ({ schema, info }) => schema.superRefine(() => {
      for (let i = 0; i < 80; i++) info(String(i))
    }),
  }] }).models[0]!
  const controller = new AbortController()
  const runtime = { signal: controller.signal, report: (item: { message: string }) => advice.push(item.message) }
  await validateCandidate(model, { title: 'Post' }, 'create', undefined, undefined, runtime)
  expect(advice).toHaveLength(50)
  controller.abort()
  await expect(validateCandidate(model, { title: 'Post' }, 'create', undefined, undefined, runtime)).rejects.toMatchObject({ name: 'AbortError' })
  expect(advice).toHaveLength(50)
})
