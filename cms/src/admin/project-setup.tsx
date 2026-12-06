import { Alert, Button, Container, Heading, Input, Label, Text } from '@medusajs/ui'
import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { DashboardRequestError } from './types.js'
import { useDashboardClient } from './dashboard-queries.js'
import { bootstrapKey } from './dashboard-queries.js'
import { LocalePicker } from './locale-picker.js'

export function ProjectSetup() {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const [projectName, setProjectName] = useState('My CMS')
  const [locale, setLocale] = useState('en')
  const [token, setToken] = useState('')
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const bootstrap = queryClient.getQueryData<{ setupAvailable?: boolean }>(bootstrapKey)
  const setupAvailable = bootstrap?.setupAvailable === true

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError(undefined)
    const credential = token
    setToken('')
    try {
      await client.initializeProject({ projectName: projectName.trim(), locale: { code: locale } }, credential)
      await queryClient.invalidateQueries({ queryKey: bootstrapKey })
    } catch (reason) {
      setError(reason instanceof DashboardRequestError ? reason.message : t('setup.failed'))
      // The server may have committed initialization before the response was lost.
      void queryClient.invalidateQueries({ queryKey: bootstrapKey }).catch(() => undefined)
    } finally { setBusy(false) }
  }

  return <main className="grid min-h-dvh place-items-center bg-ui-bg-subtle p-4">
    <Container className="grid w-full max-w-xl gap-5 p-5 sm:p-8">
      <header className="grid gap-2"><Heading level="h1">{t('setup.title')}</Heading>
        <Text size="small" className="text-ui-fg-subtle">{t('setup.description')}</Text>
      </header>
      {!setupAvailable ? <Alert variant="error"><Text size="small">{t('setup.unavailable')}</Text></Alert> : <form className="grid gap-4" onSubmit={event => void submit(event)}>
        <div className="grid gap-1"><Label htmlFor="project-name">{t('setup.projectName')}</Label>
          <Input id="project-name" required minLength={1} maxLength={120} value={projectName} disabled={busy} onChange={event => setProjectName(event.target.value)} autoComplete="organization" />
        </div>
        <fieldset className="grid gap-2">
          <legend className="text-ui-fg-base text-sm font-medium">{t('setup.language')}</legend>
          <LocalePicker code={locale} onChange={setLocale} disabled={busy} />
        </fieldset>
        <div className="grid gap-1"><Label htmlFor="setup-token">{t('setup.credential')}</Label>
          <Input id="setup-token" type="password" required autoComplete="off" value={token} disabled={busy} onChange={event => setToken(event.target.value)} />
          <Text size="xsmall" className="text-ui-fg-subtle">{t('setup.credentialHelp')}</Text>
        </div>
        {error && <Text role="alert" size="small" className="text-ui-fg-error">{error}</Text>}
        <Button type="submit" isLoading={busy} disabled={busy || !projectName.trim() || !locale.trim() || !token}>{t('setup.initialize')}</Button>
      </form>}
      <Text size="xsmall" className="text-ui-fg-subtle">{t('setup.authFuture')}</Text>
    </Container>
  </main>
}
