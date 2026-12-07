import { Alert, Button, Container, Heading, Text } from '@medusajs/ui'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { AccessTokens } from './access-tokens.js'
import { PasswordField } from '../../layouts/auth-layout.js'
import { ConnectedApplications } from './connected-applications.js'
import { bootstrapKey, useBootstrap, useDashboardClient } from '../../core/api/dashboard-queries.js'
import { DashboardRequestError } from '@klnap/cms-backend/dashboard-contract'

/** The signed-in administrator's own account: password change and their own sessions. Nothing here reaches other users. */
export function AccountSettings() {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const account = useBootstrap().data?.authentication
  const sessions = useQuery({ queryKey: ['dashboard', 'account', 'sessions'], queryFn: () => client.listSessions(), staleTime: 0 })
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [message, setMessage] = useState<{ ok: boolean; text: string }>()
  const [busy, setBusy] = useState(false)
  const minimum = account?.minPasswordLength ?? 15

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
      setMessage({ ok: false, text: reason instanceof DashboardRequestError && reason.status === 429 ? t('auth.tooManyAttempts') : t('account.passwordFailed') })
    } finally { setBusy(false) }
  }
  const refresh = () => sessions.refetch()
  const signOut = async () => {
    await client.signOut().catch(() => undefined)
    await queryClient.invalidateQueries({ queryKey: bootstrapKey })
  }

  return <div className="mx-auto grid w-full max-w-2xl gap-6 py-4">
    <Heading level="h1">{t('account.title')}</Heading>
    <Container className="grid gap-1 p-5">
      <Text size="small" weight="plus">{account?.account?.name}</Text>
      <Text size="small" className="text-ui-fg-subtle">{account?.account?.email}</Text>
    </Container>
    <Container className="p-5">
      <form className="grid gap-4" onSubmit={event => void changePassword(event)}>
        <Heading level="h2">{t('account.changePassword')}</Heading>
        <PasswordField label={t('account.currentPassword')} value={current} onChange={setCurrent} autoComplete="current-password" disabled={busy} />
        <PasswordField label={t('auth.newPassword')} value={next} onChange={setNext} autoComplete="new-password" disabled={busy} minLength={minimum} help={t('auth.passwordHelp', { count: minimum })} />
        <PasswordField label={t('auth.confirmPassword')} value={confirmation} onChange={setConfirmation} autoComplete="new-password" disabled={busy} minLength={minimum} />
        {message && (message.ok ? <Alert variant="success">{message.text}</Alert> : <Text role="alert" size="small" className="text-ui-fg-error">{message.text}</Text>)}
        <div><Button type="submit" isLoading={busy} disabled={busy || !current || !next || !confirmation}>{t('account.changePassword')}</Button></div>
      </form>
    </Container>
    <AccessTokens />
    <ConnectedApplications />
    <Container className="grid gap-4 p-5">
      <Heading level="h2">{t('account.sessions')}</Heading>
      {sessions.isError ? <Text size="small" className="text-ui-fg-error">{t('account.sessionsFailed')}</Text> : <ul className="grid gap-3">
        {(sessions.data ?? []).map(session => <li key={session.token} className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <Text size="small" weight="plus" className="truncate">{session.userAgent ?? t('account.unknownDevice')}{session.current ? ` · ${t('account.thisSession')}` : ''}</Text>
            <Text size="xsmall" className="text-ui-fg-subtle">{t('account.expires', { date: new Date(session.expiresAt).toLocaleString() })}</Text>
          </div>
          {!session.current && <Button type="button" size="small" variant="secondary" onClick={() => void client.revokeSession(session.token).then(refresh)}>{t('account.revoke')}</Button>}
        </li>)}
      </ul>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" onClick={() => void client.revokeOtherSessions().then(refresh)}>{t('account.revokeOthers')}</Button>
        <Button type="button" variant="secondary" onClick={() => void signOut()}>{t('auth.signOut')}</Button>
      </div>
    </Container>
  </div>
}
