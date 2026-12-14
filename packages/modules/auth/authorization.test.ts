import { expect, test } from 'vite-plus/test'
import type { DelegatedActor, HumanActor } from 'aonida/contracts/actor'
import { authorizeAccess, authorizeHumanPermissions, type AccessContext, type OperationAccess } from './authorization.js'

const delegated: DelegatedActor = {
  type: 'delegated', id: 'grant:editor', clientId: 'editor', name: 'Editor', grantedBy: 'user:owner',
  access: { permissions: ['documents:read', 'documents:write', 'media:read', 'translation:generate'], models: ['article'], locales: ['en', 'pl'] },
}
const field = { read: 'field.title:read', write: 'field.title:write' }
const cases: readonly [string, OperationAccess, AccessContext, boolean][] = [
  ['published read', { permission: 'documents:read', draft: true }, { stage: 'published' }, true],
  ['omitted perspective requires draft grant', { permission: 'documents:read', draft: true }, {}, false],
  ['missing additional grant', { permission: 'documents:read', additionalPermissions: ['revisions:read'] }, {}, false],
  ['scoped media catalog', { permission: 'media:read', mediaModels: true }, { models: ['article'] }, true],
  ['unbounded media catalog', { permission: 'media:read', mediaModels: true }, {}, false],
  ['mixed catalog', { permission: 'media:read', mediaModels: true }, { models: ['article', 'page'] }, false],
  ['all models requirement', { permission: 'documents:read', allModels: true }, { model: 'article' }, false],
  ['all locales requirement', { permission: 'documents:read', allLocales: true }, { locale: 'en' }, false],
  ['localized write', { permission: 'documents:write', shared: true }, { scope: 'localized' }, true],
  ['shared write', { permission: 'documents:write', shared: true }, { scope: 'localized', includeShared: true }, false],
  ['document-wide write', { permission: 'documents:write', shared: true }, { scope: 'document' }, false],
  ['source and target', { permission: 'translation:generate', locales: 'source-target' }, { locales: ['en', 'pl'] }, true],
  ['missing target', { permission: 'translation:generate', locales: 'source-target' }, { locales: ['en'] }, false],
  ['unauthorized target', { permission: 'translation:generate', locales: 'source-target' }, { locales: ['en', 'fr'] }, false],
  ['missing field write', { permission: 'translation:generate', fieldAccess: true }, { fieldPermissions: [field], grantedFieldPermissions: [field.read] }, false],
  ['missing field read', { permission: 'translation:generate', fieldAccess: true }, { fieldPermissions: [field], grantedFieldPermissions: [field.write] }, false],
  ['both field grants', { permission: 'translation:generate', fieldAccess: true }, { fieldPermissions: [field], grantedFieldPermissions: [field.read, field.write] }, true],
]
test.each(cases)('checks a delegated actor for %s', (_name, operation, context, allowed) => {
  expect(authorizeAccess(delegated, operation, context).allowed).toBe(allowed)
})

test('ordinary human permissions reject empty and malformed requirements, even in any-of mode', () => {
  const human: HumanActor = {
    type: 'user', id: 'user:editor', name: 'Editor', email: 'editor@example.test', superAdmin: false,
    permissions: ['documents:read'],
  }
  expect(authorizeHumanPermissions(human, ['documents:read', 'documents:write'], true).allowed).toBe(true)
  expect(authorizeHumanPermissions(human, ['documents:read', 'documents:write']).allowed).toBe(false)
  expect(authorizeHumanPermissions(human, ['documents:read', ''], true).allowed).toBe(false)
  expect(authorizeHumanPermissions(human, []).allowed).toBe(false)
})
