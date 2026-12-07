import { messageText } from '../i18n/errors.js'
import { useTranslation } from 'react-i18next'
import type { ReactNode } from 'react'
import { Alert, Button, Container, Heading, Skeleton, Text } from '@medusajs/ui'
import { Link } from '@tanstack/react-router'
import { dashboardRoutes } from '../core/navigation/dashboard-routes.js'

type UI = ReactNode

type ErrorFeedback = {
  error: unknown
  retry?: (() => void) | undefined
  retrying?: boolean | undefined
}

export function ErrorPanel({ title, ...feedback }: ErrorFeedback & { title: string }): UI {
  return <Alert variant="error" className="min-w-0">
    <Heading level="h2" className="wrap-anywhere">{title}</Heading>
    <InlineError {...feedback} />
  </Alert>
}

export function InlineError({ error, retry, retrying = false, detail }: ErrorFeedback & { detail?: unknown }): UI {
  const { t } = useTranslation('dashboard')
  return <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 py-2">
    <div className="min-w-0 wrap-anywhere" role="alert">
      <Text size="small" className="text-ui-fg-error">{messageText(t, error)}</Text>
      {detail !== undefined && <Text size="xsmall" className="text-ui-fg-subtle">{messageText(t, detail)}</Text>}
    </div>
    {retry && <Button type="button" size="small" variant="transparent" isLoading={retrying} aria-busy={retrying}
      onClick={retry}>{t(retrying ? 'common.status.retrying' : 'common.actions.retry')}</Button>}
  </div>
}
export function NotFound({ title, detail }: { title: string; detail: string }): UI {
  const { t } = useTranslation('dashboard')
  return <Container className="grid max-w-lg justify-items-start gap-2 p-4">
    <Heading level="h1" className="wrap-anywhere">{title}</Heading>
    <Text size="small" className="wrap-anywhere text-ui-fg-subtle">{detail}</Text>
    <Button asChild size="small" variant="secondary"><Link to={dashboardRoutes.home}>{t('navigation.backToDashboard')}</Link></Button>
  </Container>
}

export function DocumentSkeleton(): UI {
  const { t } = useTranslation('dashboard')
  return <div className="grid min-w-0 gap-3" role="status" aria-label={t('editor.fields.loadingContent')}>
    <div className="py-2"><Skeleton className="h-7 w-48 max-w-full" /></div>
    <div className="flex min-h-12 items-center justify-between gap-3 border-b border-ui-border-base py-2">
      <Skeleton className="h-6 w-24" /><Skeleton className="h-8 w-40 max-w-[50%]" />
    </div>
    <div className="mx-auto w-full max-w-[920px]">
      {Array.from({ length: 5 }, (_, index) => <div key={index} className="grid gap-2 py-3">
        <Skeleton className="h-4 w-24" /><Skeleton className="h-8 w-full" />
      </div>)}
    </div>
  </div>
}
