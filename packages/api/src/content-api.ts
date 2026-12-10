import { CONTENT_LOCALIZATION_PATH, CONTENT_QUERY_PATH, CONTENT_REDIRECT_PATH, createContentRequestHandler } from '@aonida/runtime'
import type { Runtime } from '@aonida/runtime'
import { ContentError } from '@aonida/runtime'
import type { CompiledField, ContentDraftGrant, PublishableFieldGrant, PublishableModelGrant } from '@aonida/runtime'
import type { AdminAuthentication } from '@aonida/database-postgres/authentication'
import { Hono } from 'hono'

export function createContentHTTPAPI(runtime: Runtime, authentication: Pick<AdminAuthentication, 'principal'>, anonymous = true): Hono {
  const app = new Hono()
  const handle = async (request: Request): Promise<Response> => {
    const key = request.headers.get('x-api-key')
    if (key === null && !anonymous) return authError(401, 'API_KEY_REQUIRED', 'This Content API requires an API key.')
    if (key === null) return createContentRequestHandler(runtime.content)(request)
    const resolved = await authentication.principal(request)
    if (resolved.status !== 'ok' || resolved.principal.type !== 'machine') return authError(401, 'UNAUTHENTICATED', 'Send a valid API key.')
    const principal = resolved.principal
    if (new URL(request.url).pathname === CONTENT_REDIRECT_PATH) {
      // Manual redirect records have no model or locale provenance. Limited content keys cannot enumerate them.
      if (!runtime.permissions.has('redirects:resolve') || !principal.access.permissions.includes('redirects:resolve') ||
          principal.access.models !== '*' || principal.access.locales !== '*') {
        return authError(403, 'CONTENT_KEY_FORBIDDEN', 'This API key is not granted project-wide redirect lookup.')
      }
      return createContentRequestHandler(runtime.content)(request)
    }
    if (!principal.access.permissions.includes('content:read')) return authError(403, 'CONTENT_KEY_FORBIDDEN', 'This API key is not granted Content API reads.')
    const models = principal.access.models
    const locales = principal.access.locales
    const publishableGrants: PublishableModelGrant[] = principal.kind === 'publishable' ? [...principal.access.content ?? []] : secretContentGrants(runtime, models, locales, principal.access.fields)
    const draftGrant = principal.kind === 'secret' && principal.access.permissions.includes('content:draft')
      ? publicDraftGrant(runtime, models, locales, principal.access.fields)
      : undefined
    const content = {
      getLocalizationConfig: async () => {
        const config = await runtime.content.getLocalizationConfig()
        const availableModels = config.models.flatMap(entry => {
          const grant = publishableGrants.find(candidate => candidate.model === entry.model)
          if (!grant?.operations.length || modelsScopeDenied(entry.model, models)) return []
          const accessible = entry.locales.filter(locale => (locales === '*' || locales.includes(locale)) && (grant.locales === '*' || grant.locales.includes(locale)))
          return accessible.length ? [{ model: entry.model, locales: accessible }] : []
        })
        const accessibleLocales = new Set(availableModels.flatMap(model => model.locales))
        const available = config.locales.filter(locale => accessibleLocales.has(locale.code))
        if (!available.length) throw new ContentError(403, 'CONTENT_KEY_FORBIDDEN', 'This API key does not grant Content API locale discovery.')
        return { defaultLocale: available.some(locale => locale.code === config.defaultLocale) ? config.defaultLocale : available[0]!.code,
          locales: available, models: availableModels }
      },
      query: (input: Parameters<Runtime['content']['query']>[0], context?: Parameters<Runtime['content']['query']>[1]) => runtime.content.query(input, {
        ...context, publishableGrants, keyScope: { models, locales }, ...(draftGrant ? { draftGrant } : {}),
      }),
    }
    return createContentRequestHandler(content)(request)
  }
  app.all(CONTENT_LOCALIZATION_PATH, context => handle(context.req.raw))
  app.all(CONTENT_REDIRECT_PATH, context => handle(context.req.raw))
  app.all(CONTENT_QUERY_PATH, context => handle(context.req.raw))
  return app
}

function modelsScopeDenied(model: string, scope: '*' | readonly string[]): boolean {
  return scope !== '*' && !scope.includes(model)
}

function authError(status: number, code: string, detail: string): Response {
  return Response.json({ type: 'about:blank', title: status === 401 ? 'Unauthorized' : 'Forbidden', status, code, detail, requestId: crypto.randomUUID() },
    { status, headers: { 'Cache-Control': 'private, no-store', 'Content-Type': 'application/problem+json; charset=UTF-8', 'X-Content-Type-Options': 'nosniff' } })
}

function publicDraftGrant(runtime: Runtime, models: '*' | readonly string[], locales: '*' | readonly string[], fieldGrants?: readonly import('@aonida/runtime').SecretFieldGrant[]): ContentDraftGrant {
  return { expiresAt: Date.now() + 300_000, resources: runtime.schema.models.filter(model => model.contentPublic &&
    (models === '*' || models.includes(model.id))).map(model => ({ model: model.id, ids: 'all' as const,
      locales: locales === '*' ? 'all' as const : locales, fields: secretPublicFields(model.fields, secretFieldsForModel(fieldGrants, model.id)) })) }
}

function secretContentGrants(runtime: Runtime, models: '*' | readonly string[], locales: '*' | readonly string[], fieldGrants?: readonly import('@aonida/runtime').SecretFieldGrant[]): PublishableModelGrant[] {
  return runtime.schema.models.filter(model => model.contentPublic && (models === '*' || models.includes(model.id))).map(model => ({
    model: model.id, locales, operations: model.singleton ? ['singleton'] : ['find', 'findOne', 'findById', 'count'],
    fields: publicFields(model.fields).filter(field => field.read && secretFieldCanRead(field.path, secretFieldsForModel(fieldGrants, model.id))),
  }))
}

function secretPublicFields(fields: readonly CompiledField[], grants?: readonly { readonly path: string; readonly read: boolean; readonly write: boolean }[]): string[] {
  const allowed = grants === undefined ? undefined : new Set(grants.filter(grant => grant.read).map(grant => grant.path))
  return publicFields(fields).filter(field => field.read && (allowed === undefined || allowed.has(field.path))).map(field => field.path)
}

function secretFieldCanRead(path: string, grants?: readonly { readonly path: string; readonly read: boolean; readonly write: boolean }[]): boolean {
  return grants === undefined || grants.some(grant => grant.path === path && grant.read)
}

function secretFieldsForModel(fieldGrants: readonly import('@aonida/runtime').SecretFieldGrant[] | undefined, model: string) {
  if (fieldGrants === undefined) return undefined
  return fieldGrants.find(grant => grant.model === model)?.fields ?? []
}

function publicFields(fields: readonly CompiledField[]): PublishableFieldGrant[] {
  return fields.flatMap(field => [
    ...(field.content?.public ? [{ path: field.path, read: true, filter: Boolean(field.content.filter?.length), sort: field.content.sort === true, search: field.content.search === true }] : []),
    ...publicFields(field.fields ?? []),
    ...(field.blocks ?? []).flatMap(block => publicFields(block.fields)),
  ])
}
