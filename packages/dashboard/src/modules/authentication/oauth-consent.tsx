import { Alert } from '../../components/ui/alert.js'
import { Badge } from '../../components/ui/badge.js'
import { Button } from '../../components/ui/button.js'
import { Label } from '../../components/ui/label.js'
import { Checkbox } from "../../components/ui/checkbox.js"
import { Text } from '../../components/ui/typography.js'
import { useQuery } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Permission } from '@aonida/backend/browser'
import { permissionLabel } from '../account/access-tokens.js'
import { AuthLayout } from '../../layouts/auth-layout.js'
import { useDashboardClient } from '../../core/api/dashboard-queries.js'
import { DashboardRequestError } from '@aonida/backend/dashboard-contract'

/** Permissions that delete, publish, spend or restore: shown with a warning and never preselected. */
const consequential: ReadonlySet<Permission> = new Set(['documents:delete', 'publication:publish', 'publication:unpublish', 'revisions:restore', 'trash:write', 'media:delete', 'translation:generate'])

type Scope = { all: boolean; selected: ReadonlySet<string> }

/**
 * Consent for a Remote MCP connection request. The server verifies the signed query and says what was requested;
 * this screen only lets the administrator narrow it. Reading is preselected, writing never is. The decision (and the
 * model and locale limits) is stored by the server, which grants no more than was requested.
 */
export function OAuthConsent() {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  // The page's own query string is the signed authorization request. It is sent back for verification, never interpreted here.
  const oauthQuery = window.location.search.replace(/^\?/, '')
  const view = useQuery({ queryKey: ['dashboard', 'oauth', 'authorization', oauthQuery], queryFn: () => client.getAuthorization(oauthQuery), staleTime: Infinity, retry: false })
  const [granted, setGranted] = useState<ReadonlySet<Permission> | undefined>()
  const [models, setModels] = useState<Scope>({ all: false, selected: new Set() })
  const [locales, setLocales] = useState<Scope>({ all: false, selected: new Set() })
  const [offline, setOffline] = useState(false)
  const [decision, setDecision] = useState<boolean>()
  const busy = decision !== undefined
  const submitting = useRef(false)
  const [error, setError] = useState<string>()

  if (view.isPending) return <AuthLayout title={t('oauth.consent.loading')}><Text size="small" className="text-muted-foreground">{t('oauth.consent.loading')}</Text></AuthLayout>
  if (view.isError || !view.data) return <AuthLayout title={t('oauth.consent.invalid')}><Alert variant="destructive">{t('oauth.consent.invalid')}</Alert></AuthLayout>
  const { request } = view.data
  if (!request.resourceMatches) return <AuthLayout title={t('oauth.consent.title', { name: request.clientName })}><Alert variant="destructive">{t('oauth.consent.wrongResource')}</Alert></AuthLayout>
  const selection = granted ?? new Set(request.requested.filter(permission => permission.endsWith(':read')))
  const complete = selection.size > 0 && (models.all || models.selected.size > 0) && (locales.all || locales.selected.size > 0)

  async function decide(accept: boolean) {
    if (submitting.current) return
    submitting.current = true
    setDecision(accept)
    setError(undefined)
    try {
      const result = await client.decideAuthorization(accept
        ? { oauthQuery, accept, permissions: [...selection], models: models.all ? '*' : [...models.selected], locales: locales.all ? '*' : [...locales.selected], offlineAccess: offline }
        : { oauthQuery, accept })
      window.location.assign(result.redirectUrl)
    } catch (reason) {
      setError(reason instanceof DashboardRequestError && reason.status === 400 ? t('oauth.consent.invalid') : t('oauth.consent.failed'))
      submitting.current = false
      setDecision(undefined)
    }
  }

  return <AuthLayout title={t('oauth.consent.title', { name: request.clientName })} description={t('oauth.consent.description')}>
    <div className="grid gap-4">
      {request.redirectHosts.length > 0 && <div className="grid gap-0.5">
        <Text size="small" weight="plus">{t('oauth.consent.returnsTo', { hosts: request.redirectHosts.join(', ') })}</Text>
        <Text size="xsmall" className="text-muted-foreground">{t('oauth.consent.identityNote')}</Text>
      </div>}
      <fieldset className="grid gap-2"><legend className="text-foreground text-sm font-medium">{t('oauth.consent.actions')}</legend>
        <Text size="xsmall" className="text-muted-foreground">{t('oauth.consent.requestedOnly')}</Text>
        {request.requested.map(permission => <div key={permission} className="flex items-center gap-2">
          <Checkbox id={`consent-${permission}`} checked={selection.has(permission)} disabled={busy}
            onCheckedChange={value => setGranted(() => { const next = new Set(selection); if (value === true) next.add(permission); else next.delete(permission); return next })} />
          <Label htmlFor={`consent-${permission}`}>{permissionLabel(t, permission)}</Label>
          {consequential.has(permission) && <Badge size="2xsmall" color="orange">{t('oauth.consent.consequential')}</Badge>}
        </div>)}
        {selection.has('publication:publish') && <Text size="xsmall" className="text-muted-foreground">{t('oauth.consent.publishNote')}</Text>}
        {selection.has('translation:generate') && <Text size="xsmall" className="text-muted-foreground">{t('oauth.consent.translateNote')}</Text>}
      </fieldset>
      {([['models', models, setModels, view.data.models.map(model => model.id), t('account.tokens.models'), t('account.tokens.allModels')], ['locales', locales, setLocales, view.data.locales.map(locale => locale.code), t('account.tokens.locales'), t('account.tokens.allLocales')]] as const).map(([key, scope, set, options, title, all]) =>
        <fieldset key={key} className="grid gap-2"><legend className="text-foreground text-sm font-medium">{title}</legend>
          <div className="flex items-center gap-2"><Checkbox id={`consent-${key}-all`} checked={scope.all} disabled={busy} onCheckedChange={value => set({ ...scope, all: value === true })} /><Label htmlFor={`consent-${key}-all`}>{all}</Label></div>
          {!scope.all && options.map(option => <div key={option} className="flex items-center gap-2">
            <Checkbox id={`consent-${key}-${option}`} checked={scope.selected.has(option)} disabled={busy}
              onCheckedChange={value => { const selected = new Set(scope.selected); if (value === true) selected.add(option); else selected.delete(option); set({ ...scope, selected }) }} /><Label htmlFor={`consent-${key}-${option}`}>{option}</Label></div>)}
        </fieldset>)}
      {request.offlineAccess && <div className="flex items-start gap-2">
        <Checkbox id="consent-offline" checked={offline} disabled={busy} onCheckedChange={value => setOffline(value === true)} />
        <Label htmlFor="consent-offline">{t('oauth.consent.offline')}</Label>
      </div>}
      {!complete && <Text size="xsmall" className="text-muted-foreground">{t('oauth.consent.choose')}</Text>}
      {error && <Text role="alert" size="small" className="text-destructive">{error}</Text>}
      <div className="flex gap-2">
        <Button type="button" loading={decision === true} disabled={busy || !complete} onClick={() => void decide(true)}>{t('oauth.consent.approve')}</Button>
        <Button type="button" variant="secondary" loading={decision === false} disabled={busy} onClick={() => void decide(false)}>{t('oauth.consent.deny')}</Button>
      </div>
    </div>
  </AuthLayout>
}
