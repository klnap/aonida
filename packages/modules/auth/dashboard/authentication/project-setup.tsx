import { useAppForm, useField } from 'aonida/dashboard/models/form-hooks.js'
import { message, messageText } from 'aonida/dashboard/i18n/errors.js'
import { Alert, Button, Input, Field, FieldGroup, FieldLabel } from 'aonida/ui'
import { useQueryClient } from '@tanstack/react-query'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { DashboardRequestError } from 'aonida/contracts/dashboard'
import { bootstrapKey, useDashboardClient } from 'aonida/dashboard/api/dashboard-queries.js'
import { AuthSubmit, PasswordField } from 'aonida/dashboard/layouts/auth-layout.js'
import { useDashboardBranding } from 'aonida/dashboard/layouts/branding.js'
import { LocalePicker } from '@aonida/modules/localization/dashboard/localization/locale-picker.js'
import { suggestLocaleFlag, validLocaleCode } from '@aonida/modules/localization/dashboard/localization/locale-catalogue.js'

/**
 * Protected first-run setup. A fresh installation creates the project, its first content locale and the first
 * administrator. An existing initialized project without an administrator only provisions the account and leaves
 * its locales and content untouched. The server decides whether the operator credential is required.
 */
export function ProjectSetup({ requireCredential, administratorOnly, setupAvailable, minPasswordLength, requireEmailCode }: {
  requireCredential: boolean; administratorOnly: boolean; setupAvailable: boolean; minPasswordLength: number; requireEmailCode: boolean
}) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const heading = useId()
  const branding = useDashboardBranding()
  const reducedMotion = useReducedMotion()
  const form = useAppForm({ defaultValues: { projectName: 'My Application', locale: 'en', name: '', email: '', password: '', confirmation: '', token: '' }, onSubmit: submit })
  const projectNameField = useField({ form, name: 'projectName' })
  const projectName = projectNameField.state.value
  const localeField = useField({ form, name: 'locale' })
  const locale = localeField.state.value
  const nameField = useField({ form, name: 'name' })
  const name = nameField.state.value
  const emailField = useField({ form, name: 'email' })
  const email = emailField.state.value
  const passwordField = useField({ form, name: 'password' })
  const password = passwordField.state.value
  const confirmationField = useField({ form, name: 'confirmation' })
  const confirmation = confirmationField.state.value
  const tokenField = useField({ form, name: 'token' })
  const token = tokenField.state.value
  const [error, setError] = useState<unknown>()
  const [busy, setBusy] = useState(false)
  const [created, setCreated] = useState(false)
  const localeCode = validLocaleCode(locale)
  const transition = { duration: reducedMotion ? 0 : 0.22, ease: [0, 0.71, 0.2, 1] as const }

  async function refreshDashboard() {
    try {
      await queryClient.invalidateQueries({ queryKey: bootstrapKey }).catch(() => undefined)
    } finally {
      setBusy(false)
    }
  }

  async function submit() {
    if (busy || created || (!administratorOnly && !localeCode)) return
    if (password !== confirmation) { setError(message('auth.passwordMismatch')); return }
    setBusy(true)
    setError(undefined)
    const credential = token
    tokenField.handleChange('')
    const administrator = { name: name.trim(), email: email.trim(), password }
    try {
      if (administratorOnly) await client.provisionAdministrator(administrator, credential)
      else if (localeCode) {
        const flag = suggestLocaleFlag(localeCode)
        await client.setupInstallation({ projectName: projectName.trim(), locale: { code: localeCode, ...(flag ? { flag } : {}) }, administrator }, credential)
      }
    } catch (reason) {
      setError(reason instanceof DashboardRequestError ? reason : message('setup.failed'))
      // The server may have committed part of the setup; the status decides which form comes next.
      void queryClient.invalidateQueries({ queryKey: bootstrapKey }).catch(() => undefined)
      setBusy(false)
      return
    }
    passwordField.handleChange('')
    confirmationField.handleChange('')
    setCreated(true)
    const params = new URLSearchParams(window.location.search)
    if (!requireEmailCode && !(params.has('sig') && params.has('client_id'))) {
      // Session creation uses the normal sign-in policy. Bootstrap can still show sign-in if this request fails.
      await client.signIn(administrator.email, administrator.password).catch(() => undefined)
    }
    await refreshDashboard()
  }

  return <main className="flex min-h-dvh items-center justify-center bg-ui-bg-subtle px-5 py-10" aria-labelledby={heading}>
    <motion.div
      className="flex w-full max-w-[360px] flex-col gap-6"
      initial={reducedMotion ? false : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={transition}
    >
      <header className="flex flex-col items-center gap-4 text-center">
        <div className="flex items-center" role="img" aria-label={branding.name}>{branding.logo}</div>
        <div className="space-y-1">
          <h1 id={heading} className="text-lg font-medium leading-6 text-ui-fg-base">{t(administratorOnly ? 'setup.administratorTitle' : 'setup.title')}</h1>
          {!administratorOnly && <p className="text-sm text-ui-fg-subtle">{t('setup.description')}</p>}
        </div>
      </header>
      {created ? <motion.div
        key="created"
        className="flex flex-col items-center gap-3"
        initial={reducedMotion ? false : { opacity: 0, scale: 0.98 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={transition}
      >
        <p role="status" className="text-center text-sm text-ui-fg-subtle">
          {t(busy ? 'setup.openingDashboard' : 'setup.dashboardPending')}
        </p>
        {!busy && <Button onClick={() => { setBusy(true); void refreshDashboard() }}>{t('common.actions.retry')}</Button>}
      </motion.div> : !setupAvailable ? <Alert variant="destructive">{t('setup.unavailable')}</Alert>
        : <form aria-busy={busy} onSubmit={event => { event.preventDefault(); void form.handleSubmit() }}>
          <FieldGroup>
            <div className="grid gap-3 [&_[data-slot=field]]:gap-1">
              {!administratorOnly && <>
                <Field><FieldLabel htmlFor="project-name">{t('setup.projectName')}</FieldLabel>
                  <Input id="project-name" required minLength={1} maxLength={120} value={projectName} disabled={busy} onChange={event => projectNameField.handleChange(event.target.value)} autoComplete="organization" />
                </Field>
                <fieldset className="grid gap-2">
                  <legend className="text-ui-fg-base text-sm">{t('setup.language')}</legend>
                  <LocalePicker code={locale} onChange={localeField.handleChange} disabled={busy} />
                </fieldset>
              </>}
              <Field><FieldLabel htmlFor="setup-name">{t('setup.adminName')}</FieldLabel>
                <Input id="setup-name" required maxLength={120} value={name} disabled={busy} autoComplete="name" onChange={event => nameField.handleChange(event.target.value)} />
              </Field>
              <Field><FieldLabel htmlFor="setup-email">{t('auth.email')}</FieldLabel>
                <Input id="setup-email" type="email" required maxLength={254} value={email} disabled={busy} autoComplete="username" onChange={event => emailField.handleChange(event.target.value)} />
              </Field>
              <PasswordField label={t('auth.password')} value={password} onChange={passwordField.handleChange} autoComplete="new-password" disabled={busy} minLength={minPasswordLength}
                {...(!administratorOnly && { help: t('auth.passwordHelp', { count: minPasswordLength }) })} />
              <PasswordField label={t('auth.confirmPassword')} value={confirmation} onChange={confirmationField.handleChange} autoComplete="new-password" disabled={busy} minLength={minPasswordLength} />
              {requireCredential && <Field><FieldLabel htmlFor="setup-token">{t('setup.credential')}</FieldLabel>
                <Input id="setup-token" type="password" required autoComplete="off" value={token} disabled={busy} onChange={event => tokenField.handleChange(event.target.value)} />
                <p className="text-xs text-ui-fg-subtle">{t('setup.credentialHelp')}</p>
              </Field>}
            </div>
            <AnimatePresence initial={false}>
              {error !== undefined && <motion.p
                key="error"
                role="alert"
                className="text-sm text-ui-fg-error"
                initial={reducedMotion ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: reducedMotion ? 1 : 0 }}
                transition={transition}
              >{messageText(t, error)}</motion.p>}
            </AnimatePresence>
            <AuthSubmit busy={busy} disabled={busy || !name.trim() || !email || !password || !confirmation || (requireCredential && !token) || (!administratorOnly && (!projectName.trim() || !localeCode))}>{t(administratorOnly ? 'setup.createAdministrator' : 'setup.initialize')}</AuthSubmit>
          </FieldGroup>
        </form>}
    </motion.div>
  </main>
}
