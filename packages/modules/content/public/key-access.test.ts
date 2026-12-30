import { describe, expect, test } from 'vite-plus/test'
import type { CompiledField, CompiledSchema } from "aonida/models/schema"
import { createContentAPI } from './index.js'
import { ContentError } from './types.js'
import type { ContentExecutionContext, ContentFieldAccess, ContentQueryRequest } from './types.js'

const field = (name: string, access: ContentFieldAccess): CompiledField => ({
  name, path: name, type: 'text', dataType: 'string', localized: false, required: false, unique: false, trackChanges: true,
  content: access,
})
const lifecycle = { drafts: { autosave: false }, revisions: false } as const
const schema: CompiledSchema = { version: 1, models: [
  { id: 'articles', idPrefix: 'art', lifecycle, singleton: false, publishing: true, contentPublic: true, localization: 'none', fields: [
    field('title', { public: true, filter: ['equals'], sort: true, search: true }),
    field('summary', { public: true, filter: ['equals'], sort: true, search: true }),
    field('internalNote', { public: false }),
  ] },
  { id: 'privateRecords', idPrefix: 'prv', lifecycle, singleton: false, publishing: true, contentPublic: false, localization: 'none', fields: [field('title', { public: true })] },
] }
const keyGrant: ContentExecutionContext['publishableGrants'] = [{ model: 'articles', locales: '*', operations: ['find'], fields: [
  { path: 'title', read: true, filter: false, sort: false, search: false },
] }]

function content() {
  return createContentAPI(schema, undefined, undefined, [])
}

async function failure(api: ReturnType<typeof content>, query: ContentQueryRequest, context: ContentExecutionContext) {
  try { await api.query(query, context); throw new Error('Expected query planning to reject the request.') }
  catch (error) {
    if (!(error instanceof ContentError)) throw error
    return error
  }
}

describe('Content API key query grants', () => {
  const context: ContentExecutionContext = { publishableGrants: keyGrant, keyScope: { models: ['articles'], locales: '*' } }

  test('allows only explicitly granted model operations and fields', async () => {
    const error = await failure(content(), { model: 'privateRecords' }, context)
    expect(error.status).toBe(404)
    expect(await failure(content(), { model: 'articles', operation: 'count' }, context)).toMatchObject({ status: 403, code: 'CONTENT_KEY_FORBIDDEN' })
    expect(await failure(content(), { model: 'articles', select: { summary: true } }, context)).toMatchObject({ status: 400 })
    expect(await failure(content(), { model: 'articles', select: { internalNote: true } }, context)).toMatchObject({ status: 400 })
  })

  test('requires field grants for filters, sorting and search', async () => {
    expect(await failure(content(), { model: 'articles', where: { title: 'Hello' } }, context)).toMatchObject({ status: 400 })
    expect(await failure(content(), { model: 'articles', sort: 'title' }, context)).toMatchObject({ status: 400 })
    expect(await failure(content(), { model: 'articles', search: 'hello' }, context)).toMatchObject({ status: 400 })
  })

  test('Publishable Keys cannot request draft content', async () => {
    expect(await failure(content(), { model: 'articles', draft: true }, context)).toMatchObject({ status: 401, code: 'DRAFT_UNAUTHORIZED' })
  })

  test('Secret Key draft access requires its independent content:draft grant and field scope', async () => {
    const secretContext: ContentExecutionContext = {
      ...context,
      draftGrant: { expiresAt: Date.now() + 60_000, resources: [{ model: 'articles', ids: 'all', locales: 'all', fields: ['title'] }] },
    }
    const error = await failure(content(), { model: 'articles', draft: true, select: { internalNote: true } }, secretContext)
    expect(error).toMatchObject({ status: 400 })
  })
})
