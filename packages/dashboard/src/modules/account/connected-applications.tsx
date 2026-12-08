import { Icon } from '../../components/ui/icon.js'
import { icons } from '../../components/icons.js'
import { Button } from '../../components/ui/button.js'
import { Input } from '../../components/ui/input.js'
import { Field, FieldDescription, FieldLabel } from '../../components/ui/field.js'
import { Container } from '../../components/ui/surface.js'
import { Heading } from '../../components/ui/typography.js'
import { Text } from '../../components/ui/typography.js'
import { Textarea } from '../../components/ui/textarea.js'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { permissionLabel } from './access-tokens.js'
import { useDashboardClient } from '../../core/api/dashboard-queries.js'
import { useDashboardPrompt } from '../../components/dashboard-prompt.js'

const queryKey = ['dashboard', 'account', 'applications']

/** Register, review and remove Remote MCP applications. No token or secret is ever shown: public clients have none. */
export function ConnectedApplications() {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const prompt = useDashboardPrompt()
  const applications = useQuery({ queryKey, queryFn: () => client.listApplications(), staleTime: 0 })
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [uris, setUris] = useState('')
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [removingId, setRemovingId] = useState<string>()
  const refresh = () => queryClient.invalidateQueries({ queryKey })
  const redirectUris = uris.split('\n').map(line => line.trim()).filter(Boolean)

  async function register(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError(undefined)
    try {
      await client.registerApplication({ name: name.trim(), redirectUris })
      setOpen(false); setName(''); setUris('')
      await refresh()
    } catch { setError(t('account.apps.registerFailed')) }
    finally { setBusy(false) }
  }
  async function remove(id: string, label: string) {
    if (!await prompt(t => ({ title: t('account.apps.removeTitle', { name: label }), description: t('account.apps.removeDescription'), confirmText: t('account.apps.remove'), confirmIcon: icons.action.delete, cancelText: t('common.actions.cancel'), variant: 'danger' }))) return
    setRemovingId(id)
    try {
      await client.removeApplication(id).catch(() => undefined)
      await refresh()
    } finally { setRemovingId(undefined) }
  }
  const remote = applications.data?.remote

  return <Container className="grid gap-4 p-5">
    <div className="flex items-center justify-between gap-3">
      <div><Heading level="h2">{t('account.apps.title')}</Heading>
        <Text size="small" className="text-muted-foreground">{t('account.apps.description')}</Text></div>
      {remote?.enabled && !open && <Button type="button" size="sm" onClick={() => setOpen(true)}><Icon icon={icons.action.create} />{t('account.apps.register')}</Button>}
    </div>
    {applications.isError ? <Text size="small" className="text-destructive">{t('account.apps.loadFailed')}</Text> : remote && !remote.enabled ? <Text size="small" className="text-muted-foreground">{t('account.apps.disabled')}</Text> : <>
      {remote?.resource && <Text size="xsmall" className="text-muted-foreground">{t('account.apps.endpoint')}: <code>{remote.resource}</code></Text>}
      {open && <form className="grid gap-4" onSubmit={event => void register(event)}>
        <Field><FieldLabel htmlFor="app-name">{t('account.apps.name')}</FieldLabel>
          <Input id="app-name" required maxLength={64} value={name} onChange={event => setName(event.target.value)} autoComplete="off" /></Field>
        <Field><FieldLabel htmlFor="app-uris">{t('account.apps.redirectUris')}</FieldLabel>
          <Textarea id="app-uris" required rows={3} spellCheck={false} value={uris} onChange={event => setUris(event.target.value)} aria-describedby="app-uris-help" />
          <FieldDescription id="app-uris-help">{t('account.apps.redirectUrisHelp')}</FieldDescription></Field>
        {error && <Text role="alert" size="small" className="text-destructive">{error}</Text>}
        <div className="flex gap-2">
          <Button type="submit" loading={busy} disabled={busy || !name.trim() || redirectUris.length === 0 || redirectUris.length > 5}><Icon icon={icons.action.create} />{t('account.apps.registerAction')}</Button>
          <Button type="button" variant="secondary" onClick={() => { setOpen(false); setError(undefined) }}>{t('common.actions.cancel')}</Button>
        </div>
      </form>}
      {applications.data && applications.data.applications.length === 0 && !open && <Text size="small" className="text-muted-foreground">{t('account.apps.none')}</Text>}
      <ul className="grid gap-4">
        {(applications.data?.applications ?? []).map(application => <li key={application.id} className="flex items-start justify-between gap-3">
          <div className="min-w-0 grid gap-1">
            <Text size="small" className="truncate">{application.name}</Text>
            <Text size="xsmall" className="text-muted-foreground break-all">{t('account.apps.clientId')}: {application.id}</Text>
            <Text size="xsmall" className="text-muted-foreground break-all">{application.redirectUris.join(', ')}</Text>
            {application.grants.length === 0 ? <Text size="xsmall" className="text-muted-foreground">{t('account.apps.notAuthorized')}</Text> : application.grants.map(grant => <div key={grant.administrator.id} className="grid gap-0.5">
              <Text size="xsmall">{t('account.apps.authorizedBy', { name: grant.administrator.name, date: new Date(grant.grantedAt).toLocaleDateString() })}{grant.offlineAccess ? ` · ${t('account.apps.offline')}` : ''}</Text>
              <Text size="xsmall" className="text-muted-foreground">{grant.permissions.map(permission => permissionLabel(t, permission)).join(', ')}</Text>
              <Text size="xsmall" className="text-muted-foreground">{grant.models === '*' ? t('account.tokens.allModels') : grant.models.join(', ')} · {grant.locales === '*' ? t('account.tokens.allLocales') : grant.locales.join(', ')}</Text>
            </div>)}
          </div>
          <Button type="button" size="sm" variant="destructive" loading={removingId === application.id} disabled={removingId !== undefined} onClick={() => void remove(application.id, application.name)}><Icon icon={icons.action.delete} />{t('account.apps.remove')}</Button>
        </li>)}
      </ul>
    </>}
  </Container>
}
