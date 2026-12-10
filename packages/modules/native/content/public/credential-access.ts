import type { CompiledField, CompiledSchema } from '../../../../runtime/src/schema.js'
import type { MachinePrincipal } from '../../../../runtime/src/principal.js'
import type { PublishableFieldGrant, PublishableModelGrant, SecretFieldGrant } from '../../iam/authorization.js'
import type { ContentAPI } from './index.js'
import { ContentError } from './types.js'
import type { ContentDraftGrant } from './types.js'

/** Bind public queries and discovery to the grants of a verified Content API credential. */
export function bindContentCredential(content: ContentAPI, schema: Pick<CompiledSchema, 'models'>,
  principal: MachinePrincipal, redirectLookup: boolean, redirectLookupEnabled: boolean):
  Pick<ContentAPI, 'query' | 'getLocalizationConfig' | 'resolveRedirect'> {
  if (redirectLookup) {
    // Manual redirect records have no model or locale provenance. Limited content keys cannot enumerate them.
    if (!redirectLookupEnabled || !principal.access.permissions.includes('redirects:resolve') ||
        principal.access.models !== '*' || principal.access.locales !== '*') {
      throw new ContentError(403, 'CONTENT_KEY_FORBIDDEN', 'This API key is not granted project-wide redirect lookup.')
    }
    return content
  }
  if (!principal.access.permissions.includes('content:read')) throw new ContentError(403, 'CONTENT_KEY_FORBIDDEN', 'This API key is not granted Content API reads.')
  const models = principal.access.models
  const locales = principal.access.locales
  const publishableGrants: PublishableModelGrant[] = principal.kind === 'publishable' ? [...principal.access.content ?? []] : secretContentGrants(schema, models, locales, principal.access.fields)
  const draftGrant = principal.kind === 'secret' && principal.access.permissions.includes('content:draft')
    ? publicDraftGrant(schema, models, locales, principal.access.fields)
    : undefined
  return {
    getLocalizationConfig: async () => {
      const config = await content.getLocalizationConfig()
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
    query: (input: Parameters<ContentAPI['query']>[0], context?: Parameters<ContentAPI['query']>[1]) => content.query(input, {
      ...context, publishableGrants, keyScope: { models, locales }, ...(draftGrant ? { draftGrant } : {}),
    }),
  }
}

function modelsScopeDenied(model: string, scope: '*' | readonly string[]): boolean {
  return scope !== '*' && !scope.includes(model)
}

function publicDraftGrant(schema: Pick<CompiledSchema, 'models'>, models: '*' | readonly string[], locales: '*' | readonly string[], fieldGrants?: readonly SecretFieldGrant[]): ContentDraftGrant {
  return { expiresAt: Date.now() + 300_000, resources: schema.models.filter(model => model.contentPublic &&
    (models === '*' || models.includes(model.id))).map(model => ({ model: model.id, ids: 'all' as const,
      locales: locales === '*' ? 'all' as const : locales, fields: secretPublicFields(model.fields, secretFieldsForModel(fieldGrants, model.id)) })) }
}

function secretContentGrants(schema: Pick<CompiledSchema, 'models'>, models: '*' | readonly string[], locales: '*' | readonly string[], fieldGrants?: readonly SecretFieldGrant[]): PublishableModelGrant[] {
  return schema.models.filter(model => model.contentPublic && (models === '*' || models.includes(model.id))).map(model => ({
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

function secretFieldsForModel(fieldGrants: readonly SecretFieldGrant[] | undefined, model: string) {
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
