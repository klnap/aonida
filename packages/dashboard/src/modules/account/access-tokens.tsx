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
import type { Permission } from '@aonida/backend/browser'
import { useBootstrap, useDashboardClient } from '../../core/api/dashboard-queries.js'
import { useDashboardPrompt } from '../../components/dashboard-prompt.js'
import { DashboardRequestError } from '@aonida/backend/dashboard-contract'

export function permissionLabel(t: TFunction<'dashboard'>, permission: Permission): string {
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
  }
}

type Scope = { all: boolean; selected: ReadonlySet<string> }
const toggle = (scope: Scope, value: string, on: boolean): Scope => {
  const selected = new Set(scope.selected)
  if (on) selected.add(value); else selected.delete(value)
  return { ...scope, selected }
}

/** Issue, review and revoke machine credentials. The secret is shown once and kept only in this component's state. */
export function AccessTokens() {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const prompt = useDashboardPrompt()
  const bootstrap = useBootstrap().data
  const credentials = useQuery({ queryKey: ['dashboard', 'account', 'credentials'], queryFn: () => client.listCredentials(), staleTime: 0 })
  const [open, setOpen] = useState(false)
  const [reviewing, setReviewing] = useState(false)
  const [name, setName] = useState('')
  const [days, setDays] = useState('30')
  const [granted, setGranted] = useState<ReadonlySet<Permission>>(new Set())
  const [models, setModels] = useState<Scope>({ all: false, selected: new Set() })
  const [locales, setLocales] = useState<Scope>({ all: false, selected: new Set() })
  const [secret, setSecret] = useState<string>()
  const [error, setError] = useState<unknown>()
  const [busy, setBusy] = useState(false)
  const [revokingId, setRevokingId] = useState<string>()
  const modelIds = bootstrap?.models.map(model => model.id) ?? []
  const localeCodes = bootstrap?.locales ?? []
  const complete = Boolean(name.trim()) && granted.size > 0 && (models.all || models.selected.size > 0) && (locales.all || locales.selected.size > 0)
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['dashboard', 'account', 'credentials'] })
  const reset = () => { setOpen(false); setReviewing(false); setName(''); setDays('30'); setGranted(new Set()); setModels({ all: false, selected: new Set() }); setLocales({ all: false, selected: new Set() }); setError(undefined) }

  async function create(event: FormEvent) {
    event.preventDefault()
    if (!reviewing) { setReviewing(true); return }
    if (busy || !complete) return
    setBusy(true)
    setError(undefined)
    try {
      const created = await client.createCredential({ name: name.trim(), expiresInDays: Number(days), permissions: [...granted],
        models: models.all ? '*' : [...models.selected], locales: locales.all ? '*' : [...locales.selected] })
      setSecret(created.secret)
      reset()
      await refresh()
    } catch (reason) { setError(reason instanceof DashboardRequestError ? reason : message('account.tokens.createFailed')); setReviewing(false) }
    finally { setBusy(false) }
  }
  async function revoke(id: string, label: string) {
    if (!await prompt(t => ({ title: t('account.tokens.revokeTitle', { name: label }), description: t('account.tokens.revokeDescription'), confirmText: t('account.tokens.revoke'), confirmIcon: icons.action.revoke, cancelText: t('common.actions.cancel'), variant: 'danger' }))) return
    setRevokingId(id)
    try {
      await client.revokeCredential(id).catch(() => undefined)
      await refresh()
    } finally { setRevokingId(undefined) }
  }
  const summary = (scope: Scope, all: string) => scope.all ? all : [...scope.selected].join(', ')

  return <Container className="grid gap-4 p-5">
    <div className="flex items-center justify-between gap-3">
      <div><Heading level="h2">{t('account.tokens.title')}</Heading>
        <Text size="small" className="text-muted-foreground">{t('account.tokens.description')}</Text></div>
      {!open && <Button type="button" size="sm" onClick={() => { setSecret(undefined); setOpen(true) }}><Icon icon={icons.action.create} />{t('account.tokens.create')}</Button>}
    </div>
    {secret && <Alert variant="warning">
      <div className="grid gap-2">
        <Text size="small">{t('account.tokens.secretTitle')}</Text>
        <Text size="small">{t('account.tokens.secretDescription')}</Text>
        <code className="block break-all rounded-md bg-background p-2 text-xs">{secret}</code>
        <div className="flex gap-2">
          <Button type="button" size="sm" variant="secondary" onClick={() => void navigator.clipboard.writeText(secret)}><Icon icon={icons.action.copy} />{t('account.tokens.copy')}</Button>
          <Button type="button" size="sm" variant="secondary" onClick={() => setSecret(undefined)}><Icon icon={icons.control.selected} />{t('account.tokens.stored')}</Button>
        </div>
      </div>
    </Alert>}
    {open && <form className="grid gap-4" onSubmit={event => void create(event)}>
      {!reviewing ? <>
        <Field><FieldLabel htmlFor="token-name">{t('account.tokens.name')}</FieldLabel>
          <Input id="token-name" required maxLength={32} value={name} onChange={event => setName(event.target.value)} autoComplete="off" /></Field>
        <Field><FieldLabel htmlFor="token-expiry">{t('account.tokens.expires')}</FieldLabel>
          <Select value={days} onValueChange={setDays}>
            <Select.Trigger id="token-expiry"><Select.Value /></Select.Trigger>
            <Select.Content>{['7', '30', '90', '365'].map(value => <Select.Item key={value} value={value}>{t('account.tokens.days', { count: Number(value) })}</Select.Item>)}</Select.Content>
          </Select></Field>
        <fieldset className="grid gap-2"><legend className="text-foreground text-sm">{t('account.tokens.capabilities')}</legend>
          {permissions.map(permission => <div key={permission} className="flex items-center gap-2">
            <Checkbox id={`perm-${permission}`} checked={granted.has(permission)} onCheckedChange={value => setGranted(current => { const next = new Set(current); if (value === true) next.add(permission); else next.delete(permission); return next })} />
            <Label htmlFor={`perm-${permission}`}>{permissionLabel(t, permission)}</Label></div>)}
        </fieldset>
        {([['models', models, setModels, modelIds, t('account.tokens.models'), t('account.tokens.allModels')], ['locales', locales, setLocales, localeCodes, t('account.tokens.locales'), t('account.tokens.allLocales')]] as const).map(([key, scope, set, options, title, all]) =>
          <fieldset key={key} className="grid gap-2"><legend className="text-foreground text-sm">{title}</legend>
            <div className="flex items-center gap-2"><Checkbox id={`${key}-all`} checked={scope.all} onCheckedChange={value => set({ ...scope, all: value === true })} /><Label htmlFor={`${key}-all`}>{all}</Label></div>
            {!scope.all && options.map(option => <div key={option} className="flex items-center gap-2">
              <Checkbox id={`${key}-${option}`} checked={scope.selected.has(option)} onCheckedChange={value => set(toggle(scope, option, value === true))} /><Label htmlFor={`${key}-${option}`}>{option}</Label></div>)}
          </fieldset>)}
      </> : <div className="grid gap-2" aria-live="polite">
        <Heading level="h3">{t('account.tokens.review')}</Heading>
        <Text size="small">{t('account.tokens.reviewSummary', { name: name.trim(), count: Number(days) })}</Text>
        <Text size="small">{[...granted].map(permission => permissionLabel(t, permission)).join(', ')}</Text>
        <Text size="small">{t('account.tokens.models')}: {summary(models, t('account.tokens.allModels'))}</Text>
        <Text size="small">{t('account.tokens.locales')}: {summary(locales, t('account.tokens.allLocales'))}</Text>
        <Text size="xsmall" className="text-muted-foreground">{t('account.tokens.reviewNote')}</Text>
      </div>}
      {error !== undefined && <Text role="alert" size="small" className="text-destructive">{messageText(t, error)}</Text>}
      <div className="flex gap-2">
        <Button type="submit" loading={busy} disabled={busy || !complete}>{reviewing ? <Icon icon={icons.action.create} /> : <Icon icon={icons.action.preview} />}{reviewing ? t('account.tokens.confirmCreate') : t('account.tokens.reviewAccess')}</Button>
        <Button type="button" variant="secondary" onClick={() => reviewing ? setReviewing(false) : reset()}>{reviewing ? t('account.tokens.back') : t('common.actions.cancel')}</Button>
      </div>
    </form>}
    {credentials.isError ? <Text size="small" className="text-destructive">{t('account.tokens.loadFailed')}</Text> : <ul className="grid gap-3">
      {(credentials.data ?? []).map(credential => <li key={credential.id} className="flex items-start justify-between gap-3">
        <div className="min-w-0 grid gap-0.5">
          <Text size="small" className="truncate">{credential.name} <StatusBadge color={credential.status === 'active' ? 'green' : 'grey'}>{t(credential.status === 'active' ? 'account.tokens.active' : credential.status === 'revoked' ? 'account.tokens.revoked' : 'account.tokens.expired')}</StatusBadge></Text>
          <Text size="xsmall" className="text-muted-foreground">{credential.prefix ? `${credential.prefix}… · ` : ''}{credential.expiresAt ? t('account.expires', { date: new Date(credential.expiresAt).toLocaleDateString() }) : ''}{credential.lastUsedAt ? ` · ${t('account.tokens.lastUsed', { date: new Date(credential.lastUsedAt).toLocaleString() })}` : ''}</Text>
          <Text size="xsmall" className="text-muted-foreground">{credential.permissions.map(permission => permissionLabel(t, permission)).join(', ')}</Text>
          <Text size="xsmall" className="text-muted-foreground">{credential.models === '*' ? t('account.tokens.allModels') : credential.models.join(', ')} · {credential.locales === '*' ? t('account.tokens.allLocales') : credential.locales.join(', ')}</Text>
        </div>
        {credential.status === 'active' && <Button type="button" size="sm" variant="destructive" loading={revokingId === credential.id} disabled={revokingId !== undefined} onClick={() => void revoke(credential.id, credential.name)}><Icon icon={icons.action.revoke} />{t('account.tokens.revoke')}</Button>}
      </li>)}
    </ul>}
  </Container>
}
