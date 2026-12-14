import { message, messageText } from 'aonida/dashboard/i18n/errors.js'
import { Alert, Input, Field, FieldGroup, FieldLabel } from 'aonida/ui'
import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { DashboardRequestError } from 'aonida/contracts/dashboard'
import { useDashboardClient } from 'aonida/dashboard/api/dashboard-queries.js'
import { bootstrapKey } from 'aonida/dashboard/api/dashboard-queries.js'
import { AuthLayout, AuthSubmit, PasswordField } from 'aonida/dashboard/layouts/auth-layout.js'
import { LocalePicker } from '@aonida/modules/localization/dashboard/localization/locale-picker.js'
import { suggestLocaleFlag, validLocaleCode } from '@aonida/modules/localization/dashboard/localization/locale-catalogue.js'

/**
 * Protected first-run setup. A fresh installation creates the project, its first content locale and the first
 * administrator. An existing initialized project without an administrator only provisions the account and leaves
 * its locales and content untouched. The server decides whether the operator credential is required.
 */
export function ProjectSetup({ requireCredential, administratorOnly, setupAvailable, minPasswordLength }: { requireCredential: boolean; administratorOnly: boolean; setupAvailable: boolean; minPasswordLength: number }) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const [projectName, setProjectName] = useState('My Application')
  const [locale, setLocale] = useState('en')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [token, setToken] = useState('')
  const [error, setError] = useState<unknown>()
  const [busy, setBusy] = useState(false)
  const localeCode = validLocaleCode(locale)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || (!administratorOnly && !localeCode)) return
    if (password !== confirmation) { setError(message('auth.passwordMismatch')); return }
    setBusy(true)
    setError(undefined)
    const credential = token
    setToken('')
    const administrator = { name: name.trim(), email: email.trim(), password }
    try {
      if (administratorOnly) await client.provisionAdministrator(administrator, credential)
      else if (localeCode) {
        const flag = suggestLocaleFlag(localeCode)
        await client.setupInstallation({ projectName: projectName.trim(), locale: { code: localeCode, ...(flag ? { flag } : {}) }, administrator }, credential)
      }
      setPassword(''); setConfirmation('')
      await queryClient.invalidateQueries({ queryKey: bootstrapKey })
    } catch (reason) {
      setError(reason instanceof DashboardRequestError ? reason : message('setup.failed'))
      // The server may have committed part of the setup; the status decides which form comes next.
      void queryClient.invalidateQueries({ queryKey: bootstrapKey }).catch(() => undefined)
    } finally { setBusy(false) }
  }

  return <AuthLayout title={t(administratorOnly ? 'setup.administratorTitle' : 'setup.title')} description={t(administratorOnly ? 'setup.administratorDescription' : 'setup.description')}
    footer={<p className="text-xs text-ui-fg-subtle">{t('setup.authNote')}</p>}>
    {!setupAvailable ? <Alert variant="destructive">{t('setup.unavailable')}</Alert> : <form onSubmit={event => void submit(event)}><FieldGroup>
      {!administratorOnly && <>
        <Field><FieldLabel htmlFor="project-name">{t('setup.projectName')}</FieldLabel>
          <Input id="project-name" required minLength={1} maxLength={120} value={projectName} disabled={busy} onChange={event => setProjectName(event.target.value)} autoComplete="organization" />
        </Field>
        <fieldset className="grid gap-2">
          <legend className="text-ui-fg-base text-sm">{t('setup.language')}</legend>
          <LocalePicker code={locale} onChange={setLocale} disabled={busy} />
        </fieldset>
      </>}
      <Field><FieldLabel htmlFor="setup-name">{t('setup.adminName')}</FieldLabel>
        <Input id="setup-name" required maxLength={120} value={name} disabled={busy} autoComplete="name" onChange={event => setName(event.target.value)} />
      </Field>
      <Field><FieldLabel htmlFor="setup-email">{t('auth.email')}</FieldLabel>
        <Input id="setup-email" type="email" required maxLength={254} value={email} disabled={busy} autoComplete="username" onChange={event => setEmail(event.target.value)} />
      </Field>
      <PasswordField label={t('auth.password')} value={password} onChange={setPassword} autoComplete="new-password" disabled={busy} minLength={minPasswordLength} help={t('auth.passwordHelp', { count: minPasswordLength })} />
      <PasswordField label={t('auth.confirmPassword')} value={confirmation} onChange={setConfirmation} autoComplete="new-password" disabled={busy} minLength={minPasswordLength} />
      {requireCredential && <Field><FieldLabel htmlFor="setup-token">{t('setup.credential')}</FieldLabel>
        <Input id="setup-token" type="password" required autoComplete="off" value={token} disabled={busy} onChange={event => setToken(event.target.value)} />
        <p className="text-xs text-ui-fg-subtle">{t('setup.credentialHelp')}</p>
      </Field>}
      {error !== undefined && <p role="alert" className="text-sm text-ui-fg-error">{messageText(t, error)}</p>}
      <AuthSubmit busy={busy} disabled={busy || !name.trim() || !email || !password || !confirmation || (requireCredential && !token) || (!administratorOnly && (!projectName.trim() || !localeCode))}>{t(administratorOnly ? 'setup.createAdministrator' : 'setup.initialize')}</AuthSubmit>
    </FieldGroup></form>}
  </AuthLayout>
}
