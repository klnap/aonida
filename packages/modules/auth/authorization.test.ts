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

test('human-only operations and protected administration have distinct actor boundaries', () => {
  const user: HumanActor = {
    type: 'user', id: 'user:reader', name: 'Reader', email: 'reader@example.test',
    superAdmin: false, permissions: ['documents:read'],
  }
  const machine = { type: 'machine', id: 'workflow:review', name: 'Review', access: delegated.access } as const
  const restricted = { permission: 'documents:read', humanOnly: true } as const
  const admin = { ...user, superAdmin: true }
  for (const actor of [user, machine, delegated]) {
    expect(authorizeAccess(actor, undefined, {}).allowed).toBe(false)
    expect(authorizeAccess(actor, { permission: 'human' }, {}).allowed).toBe(false)
    expect(authorizeAccess(actor, restricted, {}).allowed).toBe(actor.type === 'user')
    expect(authorizeAccess(actor, { permission: 'documents:read' }, {}).allowed).toBe(true)
    expect(authorizeAccess(actor, { permission: 'publication:publish' }, {}).allowed).toBe(false)
  }
  expect(authorizeAccess(admin, { permission: 'human' }, {}).allowed).toBe(true)
})

test('translation requires every selected field and additional permission under each grant model', () => {
  const second = { read: 'field.summary:read', write: 'field.summary:write' }
  const fields = [field, second]
  const rule = { permission: 'translation:generate', additionalPermissions: ['documents:read', 'documents:write'], fieldAccess: true } as const
  const required = [rule.permission, ...rule.additionalPermissions, field.read, field.write, second.read, second.write]
  for (const omit of [undefined, ...required]) {
    const permissions = required.filter(id => id !== omit)
    const user: HumanActor = {
      type: 'user', id: 'user:editor', name: 'Editor', email: 'editor@example.test', superAdmin: false, permissions,
    }
    const access = { ...delegated.access, permissions: delegated.access.permissions.filter(id => id !== omit) }
    const machine = { type: 'machine', id: 'workflow:translate', name: 'Translate', access } as const
    for (const actor of [user, machine, { ...delegated, access }]) {
      const grantedFieldPermissions = actor.type === 'user' ? required : permissions.filter(id => id.startsWith('field.'))
      expect(authorizeAccess(actor, rule, { fieldPermissions: fields, grantedFieldPermissions }).allowed).toBe(omit === undefined)
      expect(authorizeAccess(actor, rule, { fieldPermissions: [] }).allowed).toBe(false)
      expect(authorizeAccess(actor, rule, {}).allowed).toBe(false)
    }
  }
})

test('a permission named human cannot confer protected administrator access', () => {
  const permissions = ['human']
  const user: HumanActor = {
    type: 'user', id: 'user:reader', name: 'Reader', email: 'reader@example.test', superAdmin: false, permissions,
  }
  const access = { ...delegated.access, permissions }
  const machine = { type: 'machine', id: 'key:reader', name: 'Reader', access } as const
  for (const actor of [user, machine, { ...delegated, access }]) {
    expect(authorizeAccess(actor, { permission: 'human' }, {}).allowed).toBe(false)
  }
})

test('scoped secrets and delegated clients need independent model, locale and draft authority', () => {
  const rule = { permission: 'documents:read', model: true, locale: 'query', draft: true } as const
  const secret = { type: 'machine', kind: 'secret', id: 'key:editor', name: 'Editor', access: { ...delegated.access, fields: [] } } as const
  const target = { model: 'article', locale: 'en', stage: 'published' } as const
  for (const actor of [secret, delegated]) {
    expect(authorizeAccess(actor, rule, target).allowed).toBe(true)
    for (const denied of [
      { locale: target.locale, stage: target.stage },
      { ...target, model: 'page' },
      { model: target.model, stage: target.stage },
      { ...target, locale: 'fr' },
    ]) {
      expect(authorizeAccess(actor, rule, denied).allowed).toBe(false)
    }
    const draft = { ...target, stage: 'draft' } as const
    expect(authorizeAccess(actor, rule, draft).allowed).toBe(false)
    const elevated = { ...actor, access: { ...actor.access, permissions: ['documents:read', 'content:draft'] } }
    expect(authorizeAccess(elevated, rule, draft).allowed).toBe(true)
    expect(authorizeAccess(elevated, rule, { ...draft, locale: 'fr' }).allowed).toBe(false)
    expect(authorizeAccess(elevated, undefined, target).allowed).toBe(false)
  }
})

test('only legacy unscoped secret keys retain implicit working reads and denials name the missing permission', () => {
  const operation = { permission: 'documents:read', draft: true } as const
  const access = { permissions: ['documents:read'], models: '*', locales: '*' } as const
  const legacy = { type: 'machine', id: 'key:reader', kind: 'secret', name: 'Reader', access } as const
  expect(authorizeAccess(legacy, operation, {stage:'draft'})).toEqual({allowed:true})
  for (const actor of [delegated, { ...legacy, kind: 'publishable' as const }, { ...legacy, access: {...access,fields:[]} }]) {
    expect(authorizeAccess(actor, operation, {stage:'draft'})).toMatchObject({allowed:false,reason:expect.stringContaining('content:draft')})
  }
  expect(authorizeAccess(legacy,{...operation,additionalPermissions:['revisions:read']},{})).toMatchObject({
    allowed:false,reason:expect.stringContaining('revisions:read'),
  })
})
