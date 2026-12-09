import { Icon } from '../../components/ui/icon.js'
import { icons } from '../../components/icons.js'
import { message, messageText } from '../../i18n/errors.js'
import { Alert } from '../../components/ui/alert.js'
import { StatusBadge } from '../../components/status-badge.js'
import { Button } from '../../components/ui/button.js'
import { Input } from '../../components/ui/input.js'
import { Label } from '../../components/ui/label.js'
import { Field, FieldLabel } from '../../components/ui/field.js'
import { Checkbox } from "../../components/ui/checkbox.js"
import { Select } from "../../components/ui/select.js"
import { Container } from '../../components/ui/surface.js'
import { Heading } from '../../components/ui/typography.js'
import { Text } from '../../components/ui/typography.js'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { permissions } from '@aonida/backend/browser'
import type { ManagementCredential } from '@aonida/backend/browser'
import type { PublishableFieldGrant, PublishableModelGrant, SecretFieldGrant } from '@aonida/backend/browser'
import type { DashboardModel, DashboardField } from '@aonida/backend/dashboard-contract'
import { useBootstrap, useDashboardClient } from '../../core/api/dashboard-queries.js'
import { useDashboardPrompt } from '../../components/dashboard-prompt.js'
import { DashboardRequestError } from '@aonida/backend/dashboard-contract'

export function permissionLabel(t: TFunction<'dashboard'>, permission: string): string {
  switch (permission) {
    case 'schema:read': return t('account.tokens.permission.schemaRead')
    case 'documents:read': return t('account.tokens.permission.documentsRead')
    case 'documents:write': return t('account.tokens.permission.documentsWrite')
    case 'documents:delete': return t('account.tokens.permission.documentsDelete')
    case 'publication:publish': return t('account.tokens.permission.publish')
    case 'publication:unpublish': return t('account.tokens.permission.unpublish')
    case 'publication:schedule': return t('account.tokens.permission.schedulePublish')
    case 'publication:schedule-unpublish': return t('account.tokens.permission.scheduleUnpublish')
    case 'publication:schedule-manage': return t('account.tokens.permission.manageOwnSchedules')
    case 'publication:schedule-manage-any': return t('account.tokens.permission.manageAllSchedules')
    case 'publication:schedule-retry': return t('account.tokens.permission.retrySchedules')
    case 'scheduling-settings:read': return t('account.tokens.permission.schedulingSettingsRead')
    case 'scheduling-settings:write': return t('account.tokens.permission.schedulingSettingsWrite')
    case 'revisions:read': return t('account.tokens.permission.revisionsRead')
    case 'revisions:restore': return t('account.tokens.permission.revisionsRestore')
    case 'references:read': return t('account.tokens.permission.referencesRead')
    case 'trash:read': return t('account.tokens.permission.trashRead')
    case 'trash:write': return t('account.tokens.permission.trashWrite')
    case 'media:read': return t('account.tokens.permission.mediaRead')
    case 'media:write': return t('account.tokens.permission.mediaWrite')
    case 'media:delete': return t('account.tokens.permission.mediaDelete')
    case 'translation:generate': return t('account.tokens.permission.translate')
    case 'configuration:read': return t('account.tokens.permission.configurationRead')
    case 'configuration:write': return t('account.tokens.permission.configurationWrite')
    case 'teams:read': return t('account.tokens.permission.teamsRead')
    case 'teams:write': return t('account.tokens.permission.teamsWrite')
    case 'content:read': return t('account.tokens.permission.contentRead')
    case 'content:draft': return t('account.tokens.permission.contentDraft')
    case 'scheduling-settings:read': return t('account.tokens.permission.schedulingSettingsRead')
    case 'scheduling-settings:write': return t('account.tokens.permission.schedulingSettingsWrite')
    case 'redirects:read': return t('modules.redirects.readPermission')
    case 'redirects:create': return t('modules.redirects.createPermission')
    case 'redirects:update': return t('modules.redirects.updatePermission')
    case 'redirects:delete': return t('modules.redirects.deletePermission')
    case 'redirects:resolve': return t('modules.redirects.resolvePermission')
    case 'redirects:scopes-read': return t('modules.redirects.scopesReadPermission')
    case 'redirects:scopes-create': return t('modules.redirects.scopesCreatePermission')
    case 'redirects:scopes-update': return t('modules.redirects.scopesUpdatePermission')
    case 'redirects:scopes-delete': return t('modules.redirects.scopesDeletePermission')
    case 'transfer:import': return t('account.tokens.permission.transferImport')
    case 'transfer:export': return t('account.tokens.permission.transferExport')
    default: {
      const [resource, action] = permission.split(':')
      if (resource?.startsWith('field.')) return `${action === 'read' ? 'Read' : 'Edit'} ${resource.slice('field.'.length).replaceAll('.', ' ')}`
      return `${resource ?? permission} ${action ?? ''}`.trim()
    }
  }
}

type Scope = { all: boolean; selected: ReadonlySet<string> }
const toggle = (scope: Scope, value: string, on: boolean): Scope => {
  const selected = new Set(scope.selected)
  if (on) selected.add(value); else selected.delete(value)
  return { ...scope, selected }
}

function publishableGrants(models: readonly DashboardModel[]): PublishableModelGrant[] {
  return models.filter(model => model.contentPublic).map(model => ({ model: model.id, locales: '*',
    operations: model.singleton ? ['singleton'] : ['find', 'findOne', 'findById', 'count'],
    fields: publicFields(model.fields),
  }))
}
function publicFields(fields: readonly DashboardField[]): PublishableFieldGrant[] {
  return fields.flatMap(field => [
    ...(field.publicContent?.public ? [{ path: field.path, read: true, filter: field.publicContent.filter, sort: field.publicContent.sort, search: field.publicContent.search }] : []),
    ...publicFields(field.fields ?? []),
    ...(field.blocks ?? []).flatMap(block => publicFields(block.fields)),
  ])
}
function secretGrants(models: readonly DashboardModel[], enabled: boolean): SecretFieldGrant[] {
  const collect = (fields: readonly DashboardField[]): { path: string; read: boolean; write: boolean }[] => fields.flatMap(field => [
    { path: field.path, read: enabled, write: enabled },
    ...collect(field.fields ?? []),
    ...(field.blocks ?? []).flatMap(block => collect(block.fields)),
  ])
  return models.map(model => ({ model: model.id, fields: collect(model.fields) }))
}

/** Issue, review and revoke machine credentials. The secret is shown once and kept only in this component's state. */
export function AccessTokens() {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const prompt = useDashboardPrompt()
  const bootstrap = useBootstrap().data
  const [activeKind, setActiveKind] = useState<'publishable' | 'secret'>('secret')
  const credentials = useQuery({ queryKey: ['dashboard', 'access', 'credentials'], queryFn: () => client.listCredentials(), staleTime: 0 })
  const [open, setOpen] = useState(false)
  const [reviewing, setReviewing] = useState(false)
  const [name, setName] = useState('')
  const [editing, setEditing] = useState<ManagementCredential>()
  const [contentMatrix, setContentMatrix] = useState<readonly PublishableModelGrant[]>([])
  const [secretMatrix, setSecretMatrix] = useState<readonly SecretFieldGrant[]>([])
  const [days, setDays] = useState('30')
  const [granted, setGranted] = useState<ReadonlySet<string>>(new Set())
  const [models, setModels] = useState<Scope>({ all: false, selected: new Set() })
  const [locales, setLocales] = useState<Scope>({ all: false, selected: new Set() })
  const [secret, setSecret] = useState<string>()
  const [disclosedKind, setDisclosedKind] = useState<'publishable' | 'secret'>('secret')
  const [error, setError] = useState<unknown>()
  const [busy, setBusy] = useState(false)
  const [revokingId, setRevokingId] = useState<string>()
  const [rotatingId, setRotatingId] = useState<string>()
  const modelIds = bootstrap?.models.filter(model => activeKind === 'publishable' ? model.contentPublic : true).map(model => model.id) ?? []
  const localeCodes = bootstrap?.locales ?? []
  const complete = (!granted.has('redirects:resolve') || models.all && locales.all) && Boolean(name.trim()) && granted.size > 0 && (models.all || models.selected.size > 0) && (locales.all || locales.selected.size > 0) &&
      (activeKind !== 'publishable' || contentMatrix.some(grant => grant.operations.length > 0 && grant.fields.some(field => field.read)))
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['dashboard', 'access', 'credentials'] })
  const reset = () => { setOpen(false); setReviewing(false); setName(''); setDays('30'); setGranted(new Set()); setModels({ all: false, selected: new Set() }); setLocales({ all: false, selected: new Set() }); setEditing(undefined); setContentMatrix([]); setSecretMatrix([]); setError(undefined) }

  async function create(event: FormEvent) {
    event.preventDefault()
    if (!reviewing) { setReviewing(true); return }
    if (busy || !complete) return
    setBusy(true)
    setError(undefined)
    try {
      if (editing) {
        await client.updateCredential(editing.id, { name: name.trim(), expiresInDays: days === 'never' ? null : Number(days), permissions: [...granted],
          models: models.all ? '*' : [...models.selected], locales: locales.all ? '*' : [...locales.selected], ...(activeKind === 'publishable'
            ? { contentGrants: contentMatrix.filter(grant => models.all || models.selected.has(grant.model)) }
            : { fieldGrants: secretMatrix.filter(grant => models.all || models.selected.has(grant.model)) }) })
      } else {
        const created = await client.createCredential({ kind: activeKind, name: name.trim(), expiresInDays: days === 'never' ? null : Number(days), permissions: [...granted],
          models: models.all ? '*' : [...models.selected], locales: locales.all ? '*' : [...locales.selected], ...(activeKind === 'publishable'
            ? { contentGrants: contentMatrix.filter(grant => models.all || models.selected.has(grant.model)) }
            : { fieldGrants: secretMatrix.filter(grant => models.all || models.selected.has(grant.model)) }) })
        setDisclosedKind(activeKind)
        setSecret(created.secret)
      }
      reset()
      await refresh()
    } catch (reason) { setError(reason instanceof DashboardRequestError ? reason : message('account.tokens.createFailed')); setReviewing(false) }
    finally { setBusy(false) }
  }
  async function revoke(id: string, label: string) {
    if (!await prompt(t => ({ title: t('account.tokens.revokeTitle', { name: label }), description: t('account.tokens.revokeDescription'), confirmText: t('account.tokens.revoke'), confirmIcon: icons.action.revoke, cancelText: t('common.actions.cancel'), variant: 'danger' }))) return
    setRevokingId(id)
    setError(undefined)
    try {
      await client.revokeCredential(id)
      await refresh()
    } catch (reason) {
      setError(reason instanceof DashboardRequestError ? reason : message('account.tokens.createFailed'))
    } finally { setRevokingId(undefined) }
  }
  async function rotate(credential: ManagementCredential) {
    if (!await prompt(t => ({ title: t('account.tokens.rotateTitle', { name: credential.name }), description: t('account.tokens.rotateDescription'), confirmText: t('account.tokens.rotate'), confirmIcon: icons.action.revoke, cancelText: t('common.actions.cancel'), variant: 'danger' }))) return
    setRotatingId(credential.id)
    setError(undefined)
    setSecret(undefined)
    try { const result = await client.rotateCredential(credential.id); setDisclosedKind(credential.kind); setSecret(result.secret); await refresh() }
    catch (reason) { setError(reason instanceof DashboardRequestError ? reason : message('account.tokens.createFailed')) }
    finally { setRotatingId(undefined) }
  }
  function edit(credential: ManagementCredential) {
    setEditing(credential); setActiveKind(credential.kind); setName(credential.name); setDays(credential.expiresAt ? String(Math.max(1, Math.ceil((Date.parse(credential.expiresAt) - Date.now()) / 86_400_000))) : 'never')
    setGranted(new Set(credential.permissions)); setModels(credential.models === '*' ? { all: true, selected: new Set() } : { all: false, selected: new Set(credential.models) })
    setLocales(credential.locales === '*' ? { all: true, selected: new Set() } : { all: false, selected: new Set(credential.locales) }); setOpen(true); setReviewing(false)
    setContentMatrix(credential.contentGrants ?? [])
    setSecretMatrix(credential.fieldGrants ?? secretGrants(bootstrap?.models ?? [], true))
  }
  const summary = (scope: Scope, all: string) => scope.all ? all : [...scope.selected].join(', ')

  return <Container className="grid gap-4 p-5">
    <div className="flex items-center justify-between gap-3">
      <div><Heading level="h2">{t('account.tokens.title')}</Heading>
        <Text size="small" className="text-muted-foreground">{t('account.tokens.description')}</Text></div>
      {!open && <Button type="button" size="sm" onClick={() => { setEditing(undefined); setSecret(undefined); setGranted(activeKind === 'publishable' ? new Set(['content:read' as const]) : new Set()); setModels({ all: true, selected: new Set() }); setLocales({ all: true, selected: new Set() }); setContentMatrix(activeKind === 'publishable' ? publishableGrants(bootstrap?.models ?? []) : []); setSecretMatrix(activeKind === 'secret' ? secretGrants(bootstrap?.models ?? [], false) : []); setOpen(true) }}><Icon icon={icons.action.create} />{t('account.tokens.create')}</Button>}
    </div>
    <div role="tablist" aria-label={t('account.tokens.keyTypes')} className="flex gap-2">
      {(['publishable', 'secret'] as const).map(kind => <Button key={kind} type="button" role="tab" aria-selected={activeKind === kind} variant={activeKind === kind ? 'secondary' : 'ghost'} size="sm" disabled={open} onClick={() => setActiveKind(kind)}>{t(`account.tokens.tabs.${kind}`)}</Button>)}
    </div>
    {secret && <Alert variant="warning">
      <div className="grid gap-2">
        <Text size="small">{t(disclosedKind === 'publishable' ? 'account.tokens.publishableTitle' : 'account.tokens.secretTitle')}</Text>
        <Text size="small">{t(disclosedKind === 'publishable' ? 'account.tokens.publishableDescription' : 'account.tokens.secretDescription')}</Text>
        <code className="block break-all rounded-md bg-background p-2 text-xs">{secret}</code>
        <div className="flex gap-2">
          <Button type="button" size="sm" variant="secondary" onClick={() => void navigator.clipboard.writeText(secret)}><Icon icon={icons.action.copy} />{t('account.tokens.copy')}</Button>
          <Button type="button" size="sm" variant="secondary" onClick={() => setSecret(undefined)}><Icon icon={icons.control.selected} />{t('account.tokens.stored')}</Button>
        </div>
      </div>
    </Alert>}
    {error !== undefined && !open && <Text role="alert" size="small" className="text-destructive">{messageText(t, error)}</Text>}
    {open && <form className="grid gap-4" onSubmit={event => void create(event)}>
      {!reviewing ? <>
        <Text size="small">{t(editing ? 'account.tokens.editTitle' : 'account.tokens.tabs.' + activeKind)}</Text>
        <Field><FieldLabel htmlFor="token-name">{t('account.tokens.name')}</FieldLabel>
          <Input id="token-name" required maxLength={32} value={name} onChange={event => setName(event.target.value)} autoComplete="off" /></Field>
        <Field><FieldLabel htmlFor="token-expiry">{t('account.tokens.expires')}</FieldLabel>
          <Select value={days} onValueChange={setDays}>
            <Select.Trigger id="token-expiry"><Select.Value /></Select.Trigger>
            <Select.Content>{['7', '30', '90', '365', 'never'].map(value => <Select.Item key={value} value={value}>{value === 'never' ? t('account.tokens.neverExpires') : t('account.tokens.days', { count: Number(value) })}</Select.Item>)}</Select.Content>
          </Select></Field>
        <fieldset className="grid gap-2"><legend className="text-foreground text-sm">{t('account.tokens.capabilities')}</legend>
          {(activeKind === 'publishable' ? permissions.filter(permission => permission === 'content:read' || permission === 'redirects:resolve') : permissions).map(permission => <div key={permission} className="flex items-center gap-2">
            <Checkbox id={`perm-${permission}`} checked={granted.has(permission)} onCheckedChange={value => setGranted(current => {
              const next = new Set(current)
              if (value === true) { next.add(permission); if (permission === 'content:draft') next.add('content:read') }
              else { next.delete(permission); if (permission === 'content:read') next.delete('content:draft') }
              return next
            })} />
            <Label htmlFor={`perm-${permission}`}>{permissionLabel(t, permission)}</Label></div>)}
        </fieldset>
        {([['models', models, setModels, modelIds, t('account.tokens.models'), t('account.tokens.allModels')], ['locales', locales, setLocales, localeCodes, t('account.tokens.locales'), t('account.tokens.allLocales')]] as const).map(([key, scope, set, options, title, all]) =>
          <fieldset key={key} className="grid gap-2"><legend className="text-foreground text-sm">{title}</legend>
            <div className="flex items-center gap-2"><Checkbox id={`${key}-all`} checked={scope.all} onCheckedChange={value => set({ ...scope, all: value === true })} /><Label htmlFor={`${key}-all`}>{all}</Label></div>
            {!scope.all && options.map(option => <div key={option} className="flex items-center gap-2">
              <Checkbox id={`${key}-${option}`} checked={scope.selected.has(option)} onCheckedChange={value => set(toggle(scope, option, value === true))} /><Label htmlFor={`${key}-${option}`}>{option}</Label></div>)}
          </fieldset>)}
        {activeKind === 'secret' && <fieldset className="grid gap-3"><legend className="text-foreground text-sm">{t('account.tokens.secretMatrix')}</legend>
          <Text size="xsmall" className="text-muted-foreground">{t('account.tokens.secretMatrixDescription')}</Text>
          {secretMatrix.map((grant, modelIndex) => <fieldset key={grant.model} className="grid gap-2 rounded-md border p-3">
            <legend className="px-1 text-xs font-medium">{grant.model}</legend>
            {grant.fields.map((fieldGrant, fieldIndex) => <div key={fieldGrant.path} className="grid gap-1 border-t pt-2 sm:grid-cols-[minmax(120px,1fr)_repeat(2,auto)]">
              <span className="truncate text-xs" title={fieldGrant.path}>{fieldGrant.path}</span>
              {(['read', 'write'] as const).map(capability => <label key={capability} className="flex items-center gap-1 text-xs">
                <Checkbox checked={fieldGrant[capability]} onCheckedChange={value => setSecretMatrix(current => current.map((item, index) => index !== modelIndex ? item : {
                  ...item, fields: item.fields.map((entry, field) => field !== fieldIndex ? entry : { ...entry, [capability]: value === true }),
                }))} />{t(`account.tokens.field.${capability}`)}
              </label>)}
            </div>)}
          </fieldset>)}
        </fieldset>}
        {activeKind === 'publishable' && <fieldset className="grid gap-3"><legend className="text-foreground text-sm">{t('account.tokens.publicMatrix')}</legend>
          {contentMatrix.map((grant, modelIndex) => <fieldset key={grant.model} className="grid gap-2 rounded-md border p-3">
            <legend className="px-1 text-sm">{bootstrap?.models.find(model => model.id === grant.model)?.label ?? grant.model}</legend>
            <div className="flex flex-wrap gap-3">{(grant.operations.includes('singleton') ? ['singleton'] as const : ['find', 'findOne', 'findById', 'count'] as const).map(operation => <label key={operation} className="flex items-center gap-2 text-xs">
              <Checkbox checked={grant.operations.includes(operation)} onCheckedChange={value => setContentMatrix(current => current.map((item, index) => index !== modelIndex ? item : { ...item, operations: value === true ? [...new Set([...item.operations, operation])] : item.operations.filter(candidate => candidate !== operation) }))} />{operation}
            </label>)}</div>
            <div className="flex flex-wrap gap-3">{localeCodes.map(code => <label key={code} className="flex items-center gap-2 text-xs">
              <Checkbox checked={grant.locales === '*' || grant.locales.includes(code)} onCheckedChange={value => setContentMatrix(current => current.map((item, index) => index !== modelIndex ? item : {
                ...item, locales: value === true ? (item.locales === '*' ? '*' : [...new Set([...item.locales, code])]) : (item.locales === '*' ? localeCodes.filter(locale => locale !== code) : item.locales.filter(locale => locale !== code)),
              }))} />{code}
            </label>)}</div>
            {grant.fields.map((fieldGrant, fieldIndex) => <div key={fieldGrant.path} className="grid gap-1 border-t pt-2 sm:grid-cols-[minmax(120px,1fr)_repeat(4,auto)]">
              <span className="truncate text-xs" title={fieldGrant.path}>{fieldGrant.path}</span>
              {(['read', 'filter', 'sort', 'search'] as const).map(capability => <label key={capability} className="flex items-center gap-1 text-xs">
                <Checkbox checked={fieldGrant[capability]} disabled={capability !== 'read' && !fieldGrant.read} onCheckedChange={value => setContentMatrix(current => current.map((item, index) => index !== modelIndex ? item : { ...item,
                  fields: item.fields.map((entry, field) => field !== fieldIndex ? entry : { ...entry, [capability]: value === true,
                    ...(capability === 'read' && value !== true ? { filter: false, sort: false, search: false } : {}) }) }))} />{capability}
              </label>)}
            </div>)}
          </fieldset>)}
        </fieldset>}
      </> : <div className="grid gap-2" aria-live="polite">
        <Heading level="h3">{t('account.tokens.review')}</Heading>
        <Text size="small">{t(days === 'never' ? 'account.tokens.reviewSummaryNever' : 'account.tokens.reviewSummary', { name: name.trim(), count: Number(days) })}</Text>
        <Text size="small">{[...granted].map(permission => permissionLabel(t, permission)).join(', ')}</Text>
        <Text size="small">{t('account.tokens.models')}: {summary(models, t('account.tokens.allModels'))}</Text>
        <Text size="small">{t('account.tokens.locales')}: {summary(locales, t('account.tokens.allLocales'))}</Text>
        <Text size="xsmall" className="text-muted-foreground">{t('account.tokens.reviewNote')}</Text>
      </div>}
      {error !== undefined && <Text role="alert" size="small" className="text-destructive">{messageText(t, error)}</Text>}
      <div className="flex gap-2">
        <Button type="submit" loading={busy} disabled={busy || !complete}>{reviewing ? <Icon icon={icons.action.create} /> : <Icon icon={icons.action.preview} />}{reviewing ? t(editing ? 'account.tokens.save' : 'account.tokens.confirmCreate') : t('account.tokens.reviewAccess')}</Button>
        <Button type="button" variant="secondary" onClick={() => reviewing ? setReviewing(false) : reset()}>{reviewing ? t('account.tokens.back') : t('common.actions.cancel')}</Button>
      </div>
    </form>}
    {credentials.isError ? <Text size="small" className="text-destructive">{t('account.tokens.loadFailed')}</Text> : <ul className="grid gap-3">
      {(credentials.data ?? []).filter(credential => credential.kind === activeKind).map(credential => <li key={credential.id} className="flex items-start justify-between gap-3">
        <div className="min-w-0 grid gap-0.5">
          <Text size="small" className="truncate">{credential.name} <StatusBadge color={credential.status === 'active' ? 'green' : 'grey'}>{t(credential.status === 'active' ? 'account.tokens.active' : credential.status === 'revoked' ? 'account.tokens.revoked' : 'account.tokens.expired')}</StatusBadge></Text>
          <Text size="xsmall" className="text-muted-foreground">{credential.prefix ? `${credential.prefix}… · ` : ''}{credential.expiresAt ? t('account.expires', { date: new Date(credential.expiresAt).toLocaleDateString() }) : ''}{credential.lastUsedAt ? ` · ${t('account.tokens.lastUsed', { date: new Date(credential.lastUsedAt).toLocaleString() })}` : ''}</Text>
          <Text size="xsmall" className="text-muted-foreground">{credential.permissions.map(permission => permissionLabel(t, permission)).join(', ')}</Text>
          <Text size="xsmall" className="text-muted-foreground">{credential.models === '*' ? t('account.tokens.allModels') : credential.models.join(', ')} · {credential.locales === '*' ? t('account.tokens.allLocales') : credential.locales.join(', ')}</Text>
          {credential.kind === 'secret' ? credential.fieldGrants === undefined
            ? <Text size="xsmall" className="text-muted-foreground">{t('account.tokens.legacyFieldGrants')}</Text>
            : <Text size="xsmall" className="text-muted-foreground">{t('account.tokens.fieldGrantSummary', { read: credential.fieldGrants.reduce((count, grant) => count + grant.fields.filter(field => field.read).length, 0), write: credential.fieldGrants.reduce((count, grant) => count + grant.fields.filter(field => field.write).length, 0) })}</Text>
            : <Text size="xsmall" className="text-muted-foreground">{t('account.tokens.publishableGrantSummary', { count: credential.contentGrants?.length ?? 0 })}</Text>}
        </div>
        {credential.status === 'active' && <div className="flex gap-1">
          <Button type="button" size="sm" variant="secondary" onClick={() => edit(credential)}>{t('account.tokens.edit')}</Button>
          <Button type="button" size="sm" variant="secondary" loading={rotatingId === credential.id} disabled={rotatingId !== undefined} onClick={() => void rotate(credential)}>{t('account.tokens.rotate')}</Button>
          <Button type="button" size="sm" variant="destructive" loading={revokingId === credential.id} disabled={revokingId !== undefined} onClick={() => void revoke(credential.id, credential.name)}><Icon icon={icons.action.revoke} />{t('account.tokens.revoke')}</Button>
        </div>}
      </li>)}
    </ul>}
  </Container>
}
