import { Icon } from '../../components/ui/icon.js'
import { icons } from '../../components/icons.js'
import { message, messageText } from '../../i18n/errors.js'
import { Alert } from '../../components/ui/alert.js'
import { Button } from '../../components/ui/button.js'
import { Input } from '../../components/ui/input.js'
import { Field, FieldGroup, FieldLabel } from '../../components/ui/field.js'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { AuthLayout, AuthSubmit, PasswordField } from '../../layouts/auth-layout.js'
import { bootstrapKey, useDashboardClient } from '../../core/api/dashboard-queries.js'
import { ProjectSetup } from './project-setup.js'
import { DashboardRequestError } from '@aonida/backend/dashboard-contract'
import type { DashboardAuthRequiredError } from '@aonida/backend/dashboard-contract'

const emailPattern = '[^\\s@]+@[^\\s@]+\\.[^\\s@]+'

/** Shown instead of the Dashboard until the browser holds an administrator session. */
export function AuthenticationFlow({ required }: { required: DashboardAuthRequiredError }) {
  const { t } = useTranslation('dashboard')
  const { state } = required
  const [view, setView] = useState<'sign-in' | 'forgot'>('sign-in')
  const resetToken = window.location.pathname.endsWith('/reset-password') ? new URLSearchParams(window.location.search).get('token') : null
  const invitationToken = new URLSearchParams(window.location.hash.slice(1)).get('invitation')
  if (state.status === 'setup-required') return <ProjectSetup administratorOnly={required.projectInitialized} setupAvailable={required.setupAvailable} minPasswordLength={state.minPasswordLength} />
  if (state.status === 'unavailable') return <AuthLayout title={t('auth.unavailableTitle')}><Alert variant="destructive">{t('auth.unavailable')}</Alert></AuthLayout>
  if (state.status === 'forbidden') return <Forbidden />
  if (invitationToken !== null) return <AcceptInvitation token={invitationToken} minPasswordLength={state.minPasswordLength} />
  if (resetToken !== null && state.recovery) return <ResetPassword token={resetToken} minPasswordLength={state.minPasswordLength} />
  if (view === 'forgot' && state.recovery) return <ForgotPassword onBack={() => setView('sign-in')} />
  return <SignIn recovery={state.recovery} emailOtp={state.emailOtp} onForgot={() => setView('forgot')} />
}

function AcceptInvitation({ token, minPasswordLength }: { token: string; minPasswordLength: number }) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [error, setError] = useState<ReturnType<typeof message>>()
  const [busy, setBusy] = useState(false)
  useEffect(() => { window.history.replaceState(null, '', window.location.pathname) }, [])
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    if (password !== confirmation) { setError(message('auth.passwordMismatch')); return }
    setBusy(true); setError(undefined)
    try {
      await client.acceptInvitation({ token, firstName, lastName, password })
      setPassword(''); setConfirmation('')
      window.history.replaceState(null, '', window.location.pathname)
      await queryClient.invalidateQueries({ queryKey: bootstrapKey })
    } catch (reason) {
      setError(reason instanceof DashboardRequestError && reason.status === 0 ? message('auth.unreachable') : message('auth.invitationFailed'))
    } finally { setBusy(false) }
  }
  if (!/^[a-f0-9]{64}$/.test(token)) return <AuthLayout title={t('auth.invitationTitle')}><Alert variant="destructive">{t('auth.invitationInvalid')}</Alert></AuthLayout>
  return <AuthLayout title={t('auth.invitationTitle')} description={t('auth.invitationDescription')}>
    <form onSubmit={event => void submit(event)}><FieldGroup>
      <Field><FieldLabel htmlFor="invite-first-name">{t('auth.firstName')}</FieldLabel><Input id="invite-first-name" required autoFocus maxLength={120} value={firstName} disabled={busy} onChange={event => setFirstName(event.target.value)} /></Field>
      <Field><FieldLabel htmlFor="invite-last-name">{t('auth.lastName')}</FieldLabel><Input id="invite-last-name" required maxLength={120} value={lastName} disabled={busy} onChange={event => setLastName(event.target.value)} /></Field>
      <PasswordField label={t('auth.newPassword')} value={password} onChange={setPassword} autoComplete="new-password" disabled={busy} minLength={minPasswordLength} />
      <PasswordField label={t('auth.confirmPassword')} value={confirmation} onChange={setConfirmation} autoComplete="new-password" disabled={busy} minLength={minPasswordLength} />
      {error && <p role="alert" className="text-sm text-destructive">{messageText(t, error)}</p>}
      <AuthSubmit busy={busy} disabled={busy || !firstName.trim() || !lastName.trim() || password.length < minPasswordLength || !confirmation}><Icon icon={icons.action.submit} />{t('auth.acceptInvitation')}</AuthSubmit>
    </FieldGroup></form>
  </AuthLayout>
}

function SignIn({ recovery, emailOtp, onForgot }: { recovery: boolean; emailOtp: boolean; onForgot(): void }) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [codeSent, setCodeSent] = useState(false)
  const [method, setMethod] = useState<'password' | 'otp'>('password')
  const [error, setError] = useState<ReturnType<typeof message>>()
  const [busy, setBusy] = useState(false)
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError(undefined)
    try {
      // A pending Remote MCP connection request reaches this screen with its signed query: sign-in then resumes it.
      const params = new URLSearchParams(window.location.search)
      const resume = params.has('sig') && params.has('client_id') ? window.location.search.replace(/^\?/, '') : undefined
      const result = method === 'otp' ? await client.signInWithCode(email.trim(), code.trim()) : await client.signIn(email.trim(), password, resume)
      setPassword('')
      const next = resume && typeof result === 'object' && result !== null && (result as { redirect?: unknown }).redirect === true ? (result as { url?: unknown }).url : undefined
      if (typeof next === 'string' && /^(https?:\/\/|\/)/.test(next)) { window.location.assign(next); return }
      await queryClient.invalidateQueries({ queryKey: bootstrapKey })
    } catch (reason) {
      // One message for every credential failure, so the screen never says whether an account exists.
      setError(reason instanceof DashboardRequestError && reason.status === 429 ? message('auth.tooManyAttempts') : reason instanceof DashboardRequestError && reason.status === 0 ? message('auth.unreachable') : message('auth.invalidCredentials'))
    } finally { setBusy(false) }
  }
  async function sendCode() {
    if (busy || !email) return
    setBusy(true); setError(undefined)
    try { await client.sendSignInCode(email.trim()); setCodeSent(true) }
    catch (reason) { setError(reason instanceof DashboardRequestError && reason.status === 429 ? message('auth.tooManyAttempts') : reason instanceof DashboardRequestError && reason.status === 0 ? message('auth.unreachable') : message('auth.codeFailed')) }
    finally { setBusy(false) }
  }
  return <AuthLayout title={t('auth.signInTitle')} description={t('auth.signInDescription')}>
    <form onSubmit={event => void submit(event)}><FieldGroup>
      <Field><FieldLabel htmlFor="auth-email">{t('auth.email')}</FieldLabel>
        <Input id="auth-email" type="email" required autoComplete="username" autoFocus value={email} disabled={busy || codeSent} maxLength={254} pattern={emailPattern} onChange={event => setEmail(event.target.value)} />
      </Field>
      {method === 'password' ? <PasswordField label={t('auth.password')} value={password} onChange={setPassword} autoComplete="current-password" disabled={busy} /> : codeSent ? <Field>
        <FieldLabel htmlFor="auth-code">{t('auth.emailCode')}</FieldLabel><Input id="auth-code" inputMode="numeric" autoComplete="one-time-code" required autoFocus value={code} disabled={busy} maxLength={12} onChange={event => setCode(event.target.value.replace(/\s/g, ''))} />
      </Field> : null}
      {error && <p role="alert" className="text-sm text-destructive">{messageText(t, error)}</p>}
      {method === 'password' || codeSent ? <AuthSubmit busy={busy} disabled={busy || !email || (method === 'password' ? !password : !code)}><Icon icon={icons.navigation.account} />{t('auth.signIn')}</AuthSubmit> : <Button type="button" disabled={busy || !email} onClick={() => void sendCode()}>{t('auth.sendCode')}</Button>}
    </FieldGroup></form>
    {recovery && <Button type="button" variant="ghost" onClick={onForgot}>{t('auth.forgotPassword')}</Button>}
    {emailOtp && <Button type="button" variant="ghost" disabled={busy} onClick={() => { setMethod(method === 'password' ? 'otp' : 'password'); setCodeSent(false); setCode(''); setPassword(''); setError(undefined) }}>{method === 'password' ? t('auth.useEmailCode') : t('auth.usePassword')}</Button>}
    {method === 'otp' && codeSent && <Button type="button" variant="ghost" disabled={busy} onClick={() => void sendCode()}>{t('auth.resendCode')}</Button>}
  </AuthLayout>
}

function ForgotPassword({ onBack }: { onBack(): void }) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const [email, setEmail] = useState('')
  const [sent, setSent] = useState(false)
  const [busy, setBusy] = useState(false)
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    // The answer is the same whether or not the address belongs to an account.
    await client.requestPasswordReset(email.trim()).catch(() => undefined)
    setSent(true)
    setBusy(false)
  }
  return <AuthLayout title={t('auth.forgotTitle')} description={sent ? undefined : t('auth.forgotDescription')}>
    {sent ? <Alert role="status">{t('auth.forgotSent')}</Alert> : <form onSubmit={event => void submit(event)}><FieldGroup>
      <Field><FieldLabel htmlFor="auth-forgot-email">{t('auth.email')}</FieldLabel>
        <Input id="auth-forgot-email" type="email" required autoComplete="username" autoFocus value={email} disabled={busy} maxLength={254} pattern={emailPattern} onChange={event => setEmail(event.target.value)} />
      </Field>
      <AuthSubmit busy={busy} disabled={busy || !email}><Icon icon={icons.action.submit} />{t('auth.sendLink')}</AuthSubmit>
    </FieldGroup></form>}
    <Button type="button" variant="ghost" onClick={onBack}><Icon icon={icons.navigation.back} />{t('auth.backToSignIn')}</Button>
  </AuthLayout>
}

function ResetPassword({ token, minPasswordLength }: { token: string; minPasswordLength: number }) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [error, setError] = useState<ReturnType<typeof message>>()
  const [done, setDone] = useState(false)
  const [busy, setBusy] = useState(false)
  const leave = () => { window.history.replaceState(null, '', window.location.pathname.replace(/\/reset-password$/, '/')); void queryClient.invalidateQueries({ queryKey: bootstrapKey }) }
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    if (password !== confirmation) { setError(message('auth.passwordMismatch')); return }
    setBusy(true)
    setError(undefined)
    try {
      await client.resetPassword(token, password)
      setPassword(''); setConfirmation('')
      setDone(true)
    } catch (reason) {
      setError(reason instanceof DashboardRequestError && (reason.code === 'INVALID_TOKEN' || reason.status === 400 && reason.code !== 'PASSWORD_TOO_SHORT' && reason.code !== 'PASSWORD_TOO_LONG') ? message('auth.resetInvalid') : message('auth.resetFailed'))
    } finally { setBusy(false) }
  }
  return <AuthLayout title={t('auth.resetTitle')} description={done ? undefined : t('auth.resetDescription', { count: minPasswordLength })}>
    {done ? <><Alert role="status">{t('auth.resetDone')}</Alert><Button type="button" onClick={leave}><Icon icon={icons.navigation.account} />{t('auth.signIn')}</Button></> : <form onSubmit={event => void submit(event)}><FieldGroup>
      <PasswordField label={t('auth.newPassword')} value={password} onChange={setPassword} autoComplete="new-password" disabled={busy} minLength={minPasswordLength} />
      <PasswordField label={t('auth.confirmPassword')} value={confirmation} onChange={setConfirmation} autoComplete="new-password" disabled={busy} minLength={minPasswordLength} />
      {error && <p role="alert" className="text-sm text-destructive">{messageText(t, error)}</p>}
      <AuthSubmit busy={busy} disabled={busy || !password || !confirmation}><Icon icon={icons.action.restore} />{t('auth.resetPassword')}</AuthSubmit>
    </FieldGroup></form>}
  </AuthLayout>
}

function Forbidden() {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const [signingOut, setSigningOut] = useState(false)
  const signOut = async () => {
    if (signingOut) return
    setSigningOut(true)
    try {
      await client.signOut().catch(() => undefined)
      await queryClient.invalidateQueries({ queryKey: bootstrapKey })
    } finally { setSigningOut(false) }
  }
  return <AuthLayout title={t('auth.forbiddenTitle')} description={t('auth.forbidden')}>
    <Button type="button" variant="secondary" loading={signingOut} onClick={() => void signOut()}><Icon icon={icons.action.logout} />{t('auth.signOut')}</Button>
  </AuthLayout>
}
