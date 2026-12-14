import { InjectionZone } from 'aonida/dashboard/extensions/injection-zone.js'
import { Icon, Alert, Button, Container, Input, Heading, Text } from 'aonida/ui'
import { icons } from 'aonida/dashboard/components/icons.js'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Page, Section } from 'aonida/dashboard/layouts/page.js'
import { PasswordField } from 'aonida/dashboard/layouts/auth-layout.js'
import { ConnectedApplications } from './connected-applications.js'
import { NotificationPreferences } from '@aonida/modules/notifications/dashboard/notifications/notifications.js'
import { bootstrapKey, useBootstrap, useDashboardClient } from 'aonida/dashboard/api/dashboard-queries.js'
import { DashboardRequestError } from 'aonida/contracts/dashboard'
import { useDashboardLayout } from 'aonida/dashboard/layouts/use-dashboard-layout.js'
import type { LayoutDefinition } from 'aonida/dashboard/layouts/types.js'

const accountLayout: LayoutDefinition = {
  id: 'dashboard.settings.account', zones: [{ id: 'main' }], entries: [
    { id: 'profile', zone: 'main', required: true },
    { id: 'security', zone: 'main', required: true },
    { id: 'applications', zone: 'main', required: true },
    { id: 'notifications', zone: 'main', required: true },
    { id: 'sessions', zone: 'main', required: true },
  ],
}
const selfServiceAccountLayout: LayoutDefinition = {
  id: 'dashboard.settings.account.self', zones: [{ id: 'main' }], entries: [
    { id: 'profile', zone: 'main', required: true },
    { id: 'security', zone: 'main', required: true },
    { id: 'sessions', zone: 'main', required: true },
  ],
}

/** The signed-in administrator's own account: password change and their own sessions. Nothing here reaches other users. */
export function AccountSettings() {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const bootstrap = useBootstrap().data
  const account = bootstrap?.authentication
  const layout = useDashboardLayout(bootstrap?.administrator === false ? selfServiceAccountLayout : accountLayout, bootstrap?.workspaceIdentity, account?.account?.email, entry => {
    switch (entry.id) {
      case 'profile': return t('account.title')
      case 'security': return t('account.changePassword')
      case 'applications': return t('account.apps.title')
      case 'notifications': return t('notifications.preferencesTitle')
      default: return t('account.sessions')
    }
  })
  const sessions = useQuery({ queryKey: ['dashboard', 'account', 'sessions'], queryFn: () => client.listSessions(), staleTime: 0 })
  const profileQuery = useQuery({ queryKey: ['dashboard', 'account', 'profile'], queryFn: () => client.getOwnProfile(), staleTime: 0 })
  const [profileDraft, setProfileDraft] = useState<{ firstName: string; lastName: string }>({ firstName: '', lastName: '' })
  const [profileDirty, setProfileDirty] = useState(false)
  const [profileBusy, setProfileBusy] = useState(false)
  const [profileMessage, setProfileMessage] = useState<{ ok: boolean; text: string }>()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [message, setMessage] = useState<{ ok: boolean; text: string }>()
  const [busy, setBusy] = useState(false)
  const [confirmationPassword, setConfirmationPassword] = useState('')
  const [revocationFailed, setRevocationFailed] = useState(false)
  const [revokingSession, setRevokingSession] = useState<string>()
  const [revokingOthers, setRevokingOthers] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const sessionActionPending = revokingSession !== undefined || revokingOthers || signingOut
  const minimum = account?.minPasswordLength ?? 15

  useEffect(() => {
    if (profileQuery.data && !profileDirty) setProfileDraft({ firstName: profileQuery.data.firstName, lastName: profileQuery.data.lastName })
  }, [profileQuery.data, profileDirty])

  async function saveProfile(event: FormEvent) {
    event.preventDefault()
    const profile = profileQuery.data
    if (!profile || profileBusy) return
    setProfileBusy(true)
    setProfileMessage(undefined)
    try {
      const saved = await client.updateOwnProfile({ expectedVersion: profile.version, ...profileDraft, profile: profile.profile })
      queryClient.setQueryData(['dashboard', 'account', 'profile'], saved)
      setProfileDirty(false)
      setProfileMessage({ ok: true, text: t('account.profileSaved') })
      await queryClient.invalidateQueries({ queryKey: bootstrapKey })
    } catch (reason) {
      setProfileMessage({ ok: false, text: reason instanceof DashboardRequestError && reason.status === 409 ? t('account.profileConflict') : t('account.profileFailed') })
    } finally { setProfileBusy(false) }
  }

  async function changePassword(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    if (next !== confirmation) { setMessage({ ok: false, text: t('auth.passwordMismatch') }); return }
    setBusy(true)
    setMessage(undefined)
    try {
      await client.changePassword(current, next)
      setCurrent(''); setNext(''); setConfirmation('')
      setMessage({ ok: true, text: t('account.passwordChanged') })
      await sessions.refetch()
    } catch (reason) {
      const blocked = reason instanceof DashboardRequestError && reason.code === 'PASSWORD_BLOCKED'
      const limited = reason instanceof DashboardRequestError && reason.status === 429
      setMessage({ ok: false, text: blocked ? t('auth.passwordBlocked') : limited ? t('auth.tooManyAttempts') : t('account.passwordFailed') })
    } finally { setBusy(false) }
  }
  const refresh = () => sessions.refetch()
  const revokeSession = async (token?: string) => {
    if (sessionActionPending || !confirmationPassword) return
    setRevocationFailed(false)
    setRevokingSession(token)
    setRevokingOthers(!token)
    try {
      if (token) await client.revokeSession(token, confirmationPassword)
      else await client.revokeOtherSessions(confirmationPassword)
      await refresh()
    } catch { setRevocationFailed(true) }
    finally {
      setConfirmationPassword('')
      setRevokingSession(undefined)
      setRevokingOthers(false)
    }
  }
  const signOut = async () => {
    if (sessionActionPending) return
    setSigningOut(true)
    try {
      await client.signOut().catch(() => undefined)
      await queryClient.invalidateQueries({ queryKey: bootstrapKey })
    } finally { setSigningOut(false) }
  }

  const sections: Record<string, ReactNode> = {
    profile: <Container className="grid gap-4 p-5">
      {profileQuery.isError ? <Text role="alert" size="small" className="text-ui-fg-error">{t('account.profileFailed')}</Text> : <form className="grid gap-4" onSubmit={event => void saveProfile(event)}>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="grid gap-1 text-sm">{t('auth.firstName')}<Input autoComplete="given-name" maxLength={120} value={profileDraft.firstName} disabled={!profileQuery.data || profileBusy} onChange={event => { setProfileDirty(true); setProfileDraft(current => ({ ...current, firstName: event.target.value })) }} /></label>
          <label className="grid gap-1 text-sm">{t('auth.lastName')}<Input autoComplete="family-name" maxLength={120} value={profileDraft.lastName} disabled={!profileQuery.data || profileBusy} onChange={event => { setProfileDirty(true); setProfileDraft(current => ({ ...current, lastName: event.target.value })) }} /></label>
        </div>
        <Text size="small" className="text-ui-fg-subtle">{profileQuery.data?.email ?? account?.account?.email}</Text>
        {profileMessage && (profileMessage.ok ? <Alert variant="success">{profileMessage.text}</Alert> : <Text role="alert" size="small" className="text-ui-fg-error">{profileMessage.text}</Text>)}
        <div><Button type="submit" size="sm" loading={profileBusy} disabled={!profileDirty || profileBusy || !profileQuery.data}><Icon icon={icons.action.save} />{t('account.saveProfile')}</Button></div>
      </form>}
    </Container>,
    security: <Container className="p-5">
      <form className="grid gap-4" onSubmit={event => void changePassword(event)}>
        <Heading level="h2">{t('account.changePassword')}</Heading>
        <PasswordField label={t('account.currentPassword')} value={current} onChange={setCurrent} autoComplete="current-password" disabled={busy} />
        <PasswordField label={t('auth.newPassword')} value={next} onChange={setNext} autoComplete="new-password" disabled={busy} minLength={minimum} help={t('auth.passwordHelp', { count: minimum })} />
        <PasswordField label={t('auth.confirmPassword')} value={confirmation} onChange={setConfirmation} autoComplete="new-password" disabled={busy} minLength={minimum} />
        {message && (message.ok ? <Alert variant="success">{message.text}</Alert> : <Text role="alert" size="small" className="text-ui-fg-error">{message.text}</Text>)}
        <div><Button type="submit" loading={busy} disabled={busy || !current || !next || !confirmation}><Icon icon={icons.navigation.tokens} />{t('account.changePassword')}</Button></div>
      </form>
    </Container>,
    applications: <ConnectedApplications />,
    notifications: <NotificationPreferences />,
    sessions: <Section>
      <Section.Header><Heading level="h2">{t('account.sessions')}</Heading></Section.Header>
      <Section.Body className="grid gap-4">
        <PasswordField label={t('account.currentPassword')} value={confirmationPassword} onChange={setConfirmationPassword} autoComplete="current-password" disabled={sessionActionPending} />
        {revocationFailed && <Alert variant="destructive">{t('account.revocationFailed')}</Alert>}
        {sessions.isError ? <Text size="small" className="text-ui-fg-error">{t('account.sessionsFailed')}</Text> : <ul className="grid gap-3">
          {(sessions.data ?? []).map(session => <li key={session.token} className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <Text size="small" className="truncate">{session.userAgent ?? t('account.unknownDevice')}{session.current ? ` · ${t('account.thisSession')}` : ''}</Text>
              <Text size="xsmall" className="text-ui-fg-subtle">{t('account.expires', { date: new Date(session.expiresAt).toLocaleString() })}</Text>
            </div>
            {!session.current && <Button type="button" size="sm" variant="destructive" loading={revokingSession === session.token} disabled={sessionActionPending || !confirmationPassword} onClick={() => void revokeSession(session.token)}><Icon icon={icons.action.revoke} />{t('account.revoke')}</Button>}
          </li>)}
        </ul>}
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="destructive" loading={revokingOthers} disabled={sessionActionPending || !confirmationPassword} onClick={() => void revokeSession()}><Icon icon={icons.action.revoke} />{t('account.revokeOthers')}</Button>
          <Button type="button" variant="secondary" loading={signingOut} disabled={sessionActionPending} onClick={() => void signOut()}><Icon icon={icons.action.logout} />{t('auth.signOut')}</Button>
        </div>
      </Section.Body>
    </Section>,
  }
  return <div className="mx-auto grid w-full max-w-2xl gap-6 py-4">
    <Page><InjectionZone name="account.before" context={{ view: 'account' }} />
      <Page.Header title={t('account.title')} />
      <Page.Body>
        {layout.editor}
        {(layout.resolved.zones.main ?? []).map(entry => <div key={entry.id}>{sections[entry.id]}</div>)}
      </Page.Body>
    <InjectionZone name="account.after" context={{ view: 'account' }} /></Page>
  </div>
}
