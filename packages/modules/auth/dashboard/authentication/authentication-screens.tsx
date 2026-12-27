import { useAppForm, useField } from 'aonida/dashboard/models/form-hooks.js'
import { recoveryToken } from './recovery-link.js'
import { OtpInput, Icon, Alert, Button, Input, Field, FieldGroup, FieldLabel } from 'aonida/ui'
import { icons } from 'aonida/dashboard/components/icons.js'
import { message, messageText } from 'aonida/dashboard/i18n/errors.js'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AuthLayout, AuthSubmit, PasswordField } from 'aonida/dashboard/layouts/auth-layout.js'
import { useDashboardBranding } from 'aonida/dashboard/layouts/branding.js'
import { bootstrapKey, useDashboardClient } from 'aonida/dashboard/api/dashboard-queries.js'
import { ProjectSetup } from './project-setup.js'
import { DashboardRequestError } from 'aonida/contracts/dashboard'
import type { DashboardAuthRequiredError } from 'aonida/contracts/dashboard'

const emailPattern = '[^\\s@]+@[^\\s@]+\\.[^\\s@]+'

/** Shown instead of the Dashboard until the browser holds an administrator session. */
export function AuthenticationFlow({ required }: { required: DashboardAuthRequiredError }) {
  const { t } = useTranslation('dashboard')
  const { state } = required
  const [view, setView] = useState<'sign-in' | 'forgot'>('sign-in')
  const [resetToken, setResetToken] = useState(() => recoveryToken(window.location))
  useEffect(() => {
    if (resetToken !== null) window.history.replaceState(window.history.state, '', window.location.pathname)
  }, [resetToken])
  const [invitationToken, setInvitationToken] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get('invitation'))
  if (state.status === 'setup-required') return <ProjectSetup requireCredential={!state.localProvisioning} administratorOnly={required.projectInitialized} setupAvailable={required.setupAvailable} minPasswordLength={state.minPasswordLength} requireEmailCode={state.requireEmailCode === true} />
  if (state.status === 'unavailable') return <AuthLayout title={t('auth.unavailableTitle')}><Alert variant="destructive">{t('auth.unavailable')}</Alert></AuthLayout>
  if (state.status === 'forbidden') return <Forbidden />
  if (invitationToken !== null) return <AcceptInvitation onAccepted={() => setInvitationToken(null)} token={invitationToken} minPasswordLength={state.minPasswordLength} />
  if (resetToken !== null && state.recovery) return <ResetPassword onLeave={() => setResetToken(null)} token={resetToken} minPasswordLength={state.minPasswordLength} />
  if (view === 'forgot' && state.recovery) return <ForgotPassword onBack={() => setView('sign-in')} />
  return <SignIn recovery={state.recovery} emailOtp={state.emailOtp} combined={state.requireEmailCode === true} onForgot={() => setView('forgot')} />
}

function AcceptInvitation({ token, minPasswordLength, onAccepted }: { onAccepted: () => void; token: string; minPasswordLength: number }) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const form = useAppForm({ defaultValues: { firstName: '', lastName: '', password: '', confirmation: '' }, onSubmit: submit })
  const firstNameField = useField({ form, name: 'firstName' })
  const firstName = firstNameField.state.value
  const lastNameField = useField({ form, name: 'lastName' })
  const lastName = lastNameField.state.value
  const passwordField = useField({ form, name: 'password' })
  const password = passwordField.state.value
  const confirmationField = useField({ form, name: 'confirmation' })
  const confirmation = confirmationField.state.value
  const [error, setError] = useState<ReturnType<typeof message>>()
  const [busy, setBusy] = useState(false)
  useEffect(() => { window.history.replaceState(null, '', window.location.pathname) }, [])
  async function submit() {
    if (busy) return
    if (password !== confirmation) { setError(message('auth.passwordMismatch')); return }
    setBusy(true); setError(undefined)
    try {
      await client.acceptInvitation({ token, firstName, lastName, password })
      passwordField.handleChange(''); confirmationField.handleChange('')
      onAccepted()
      await queryClient.invalidateQueries({ queryKey: bootstrapKey })
    } catch (reason) {
      setError(reason instanceof DashboardRequestError && reason.status === 0 ? message('auth.unreachable') : message('auth.invitationFailed'))
    } finally { setBusy(false) }
  }
  if (!/^[a-f0-9]{64}$/.test(token)) return <AuthLayout title={t('auth.invitationTitle')}><Alert variant="destructive">{t('auth.invitationInvalid')}</Alert></AuthLayout>
  return <AuthLayout title={t('auth.invitationTitle')} description={t('auth.invitationDescription')}>
    <form onSubmit={event => { event.preventDefault(); void form.handleSubmit() }}><FieldGroup>
      <Field><FieldLabel htmlFor="invite-first-name">{t('auth.firstName')}</FieldLabel><Input id="invite-first-name" required autoFocus maxLength={120} value={firstName} disabled={busy} onChange={event => firstNameField.handleChange(event.target.value)} /></Field>
      <Field><FieldLabel htmlFor="invite-last-name">{t('auth.lastName')}</FieldLabel><Input id="invite-last-name" required maxLength={120} value={lastName} disabled={busy} onChange={event => lastNameField.handleChange(event.target.value)} /></Field>
      <PasswordField label={t('auth.newPassword')} value={password} onChange={passwordField.handleChange} autoComplete="new-password" disabled={busy} minLength={minPasswordLength} />
      <PasswordField label={t('auth.confirmPassword')} value={confirmation} onChange={confirmationField.handleChange} autoComplete="new-password" disabled={busy} minLength={minPasswordLength} />
      {error && <p role="alert" className="text-sm text-ui-fg-error">{messageText(t, error)}</p>}
      <AuthSubmit busy={busy} disabled={busy || !firstName.trim() || !lastName.trim() || password.length < minPasswordLength || !confirmation}><Icon icon={icons.action.submit} />{t('auth.acceptInvitation')}</AuthSubmit>
    </FieldGroup></form>
  </AuthLayout>
}

function SignIn({ recovery, emailOtp, combined, onForgot }: { recovery: boolean; emailOtp: boolean; combined: boolean; onForgot(): void }) {
  const { t } = useTranslation('dashboard')
  const heading = useId()
  const branding = useDashboardBranding()
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const form = useAppForm({ defaultValues: { email: '', password: '', code: '' }, onSubmit: submit })
  const emailField = useField({ form, name: 'email' })
  const email = emailField.state.value
  const passwordField = useField({ form, name: 'password' })
  const password = passwordField.state.value
  const codeField = useField({ form, name: 'code' })
  const code = codeField.state.value
  const [codeSent, setCodeSent] = useState(false)
  const [method, setMethod] = useState<'password' | 'otp'>('password')
  const [error, setError] = useState<ReturnType<typeof message>>()
  const [busy, setBusy] = useState(false)
  async function submit() {
    if (busy) return
    if (combined && !codeSent) return sendCode()
    setBusy(true)
    setError(undefined)
    try {
      // A pending Remote MCP connection request reaches this screen with its signed query: sign-in then resumes it.
      const params = new URLSearchParams(window.location.search)
      const resume = params.has('sig') && params.has('client_id') ? window.location.search.replace(/^\?/, '') : undefined
      const result = method === 'otp' ? await client.signInWithCode(email.trim(), code.trim()) : await client.signIn(email.trim(), password, resume, combined ? code.trim() : undefined)
      passwordField.handleChange('')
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
    try { await client.sendSignInCode(email.trim(), combined); setCodeSent(true) }
    catch (reason) { setError(reason instanceof DashboardRequestError && reason.status === 429 ? message('auth.tooManyAttempts') : reason instanceof DashboardRequestError && reason.status === 0 ? message('auth.unreachable') : message('auth.codeFailed')) }
    finally { setBusy(false) }
  }
  return <main className="flex min-h-dvh items-center justify-center bg-ui-bg-subtle px-5 py-10" aria-labelledby={heading}>
    <div className="flex w-full max-w-[280px] flex-col gap-6">
      <header className="flex flex-col items-center gap-4 text-center">
        <div className="flex items-center" role="img" aria-label={branding.name}>{branding.logo}</div>
        <h1 id={heading} className="text-lg font-medium leading-6 text-ui-fg-base">{t('auth.signInTitle')}</h1>
      </header>
      <form onSubmit={event => { event.preventDefault(); void form.handleSubmit() }}><FieldGroup>
        <div className="grid gap-3 [&_[data-slot=field]]:gap-1">
          <Field><FieldLabel htmlFor="auth-email">{t('auth.email')}</FieldLabel>
            <Input id="auth-email" type="email" required autoComplete="username" autoFocus value={email} disabled={busy || codeSent} maxLength={254} pattern={emailPattern} onChange={event => emailField.handleChange(event.target.value)} />
          </Field>
          {method === 'password' ? <PasswordField label={t('auth.password')} value={password} onChange={passwordField.handleChange} autoComplete="current-password" disabled={busy} /> : null}
          {codeSent ? <Field>
            <FieldLabel htmlFor="auth-code">{t('auth.emailCode')}</FieldLabel><OtpInput id="auth-code" required autoFocus value={code} disabled={busy} length={12} onChange={codeField.handleChange} />
          </Field> : null}
        </div>
        {error && <p role="alert" className="text-sm text-ui-fg-error">{messageText(t, error)}</p>}
        {(method === 'password' && !combined) || codeSent ? <AuthSubmit busy={busy} disabled={busy || !email || (method === 'password' && !password) || (codeSent && !code)}>{t('auth.signIn')}</AuthSubmit> : <Button type="button" disabled={busy || !email} onClick={() => void sendCode()}>{t('auth.sendCode')}</Button>}
      </FieldGroup></form>
      {(recovery || emailOtp || codeSent) && <div className="grid gap-1">
        {recovery && <Button type="button" variant="ghost" onClick={onForgot}>{t('auth.forgotPassword')}</Button>}
        {emailOtp && <Button type="button" variant="ghost" disabled={busy} onClick={() => { setMethod(method === 'password' ? 'otp' : 'password'); setCodeSent(false); codeField.handleChange(''); passwordField.handleChange(''); setError(undefined) }}>{method === 'password' ? t('auth.useEmailCode') : t('auth.usePassword')}</Button>}
        {codeSent && <Button type="button" variant="ghost" disabled={busy} onClick={() => void sendCode()}>{t('auth.resendCode')}</Button>}
      </div>}
    </div>
  </main>
}

function ForgotPassword({ onBack }: { onBack(): void }) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const form = useAppForm({ defaultValues: { email: '' }, onSubmit: submit })
  const emailField = useField({ form, name: 'email' })
  const email = emailField.state.value
  const [sent, setSent] = useState(false)
  const [busy, setBusy] = useState(false)
  async function submit() {
    if (busy) return
    setBusy(true)
    // The answer is the same whether or not the address belongs to an account.
    await client.requestPasswordReset(email.trim()).catch(() => undefined)
    setSent(true)
    setBusy(false)
  }
  return <AuthLayout title={t('auth.forgotTitle')} description={sent ? undefined : t('auth.forgotDescription')}>
    {sent ? <Alert role="status">{t('auth.forgotSent')}</Alert> : <form onSubmit={event => { event.preventDefault(); void form.handleSubmit() }}><FieldGroup>
      <Field><FieldLabel htmlFor="auth-forgot-email">{t('auth.email')}</FieldLabel>
        <Input id="auth-forgot-email" type="email" required autoComplete="username" autoFocus value={email} disabled={busy} maxLength={254} pattern={emailPattern} onChange={event => emailField.handleChange(event.target.value)} />
      </Field>
      <AuthSubmit busy={busy} disabled={busy || !email}><Icon icon={icons.action.submit} />{t('auth.sendLink')}</AuthSubmit>
    </FieldGroup></form>}
    <Button type="button" variant="ghost" onClick={onBack}><Icon icon={icons.navigation.back} />{t('auth.backToSignIn')}</Button>
  </AuthLayout>
}

function ResetPassword({ token, minPasswordLength, onLeave }: { onLeave: () => void; token: string; minPasswordLength: number }) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const form = useAppForm({ defaultValues: { password: '', confirmation: '' }, onSubmit: submit })
  const passwordField = useField({ form, name: 'password' })
  const password = passwordField.state.value
  const confirmationField = useField({ form, name: 'confirmation' })
  const confirmation = confirmationField.state.value
  const [error, setError] = useState<ReturnType<typeof message>>()
  const [done, setDone] = useState(false)
  const [busy, setBusy] = useState(false)
  const leave = () => { onLeave(); window.history.replaceState(null, '', window.location.pathname.replace(/\/reset-password$/, '/')); void queryClient.invalidateQueries({ queryKey: bootstrapKey }) }
  async function submit() {
    if (busy) return
    if (password !== confirmation) { setError(message('auth.passwordMismatch')); return }
    setBusy(true)
    setError(undefined)
    try {
      await client.resetPassword(token, password)
      passwordField.handleChange(''); confirmationField.handleChange('')
      setDone(true)
    } catch (reason) {
      if (reason instanceof DashboardRequestError && reason.code === 'PASSWORD_BLOCKED') {
        setError(message('auth.passwordBlocked'))
        return
      }
      setError(reason instanceof DashboardRequestError && (reason.code === 'INVALID_TOKEN' || reason.status === 400 && reason.code !== 'PASSWORD_TOO_SHORT' && reason.code !== 'PASSWORD_TOO_LONG') ? message('auth.resetInvalid') : message('auth.resetFailed'))
    } finally { setBusy(false) }
  }
  return <AuthLayout title={t('auth.resetTitle')} description={done ? undefined : t('auth.resetDescription', { count: minPasswordLength })}>
    {done ? <><Alert role="status">{t('auth.resetDone')}</Alert><Button type="button" onClick={leave}><Icon icon={icons.navigation.account} />{t('auth.signIn')}</Button></> : <form onSubmit={event => { event.preventDefault(); void form.handleSubmit() }}><FieldGroup>
      <PasswordField label={t('auth.newPassword')} value={password} onChange={passwordField.handleChange} autoComplete="new-password" disabled={busy} minLength={minPasswordLength} />
      <PasswordField label={t('auth.confirmPassword')} value={confirmation} onChange={confirmationField.handleChange} autoComplete="new-password" disabled={busy} minLength={minPasswordLength} />
      {error && <p role="alert" className="text-sm text-ui-fg-error">{messageText(t, error)}</p>}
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
