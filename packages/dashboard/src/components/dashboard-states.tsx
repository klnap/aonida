import { Icon } from './ui/icon.js'
import { icons } from './icons.js'
import { messageText } from '../i18n/errors.js'
import { useTranslation } from 'react-i18next'
import type { ReactNode } from 'react'
import { Alert } from './ui/alert.js'
import { Button } from './ui/button.js'
import { Container } from './ui/surface.js'
import { Heading } from './ui/typography.js'
import { Text } from './ui/typography.js'
import { Skeleton } from './ui/skeleton.js'
import { Link } from '@tanstack/react-router'
import { dashboardRoutes } from '../core/navigation/dashboard-routes.js'

type UI = ReactNode

type ErrorFeedback = {
  error: unknown
  retry?: (() => void) | undefined
  retrying?: boolean | undefined
}

export function ErrorPanel({ title, ...feedback }: ErrorFeedback & { title: string }): UI {
  return <Alert variant="destructive" className="min-w-0">
    <Heading level="h2" className="wrap-anywhere">{title}</Heading>
    <InlineError {...feedback} />
  </Alert>
}

export function InlineError({ error, retry, retrying = false, detail }: ErrorFeedback & { detail?: unknown }): UI {
  const { t } = useTranslation('dashboard')
  return <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 py-2">
    <div className="min-w-0 wrap-anywhere" role="alert">
      <Text size="small" className="text-destructive">{messageText(t, error)}</Text>
      {detail !== undefined && <Text size="xsmall" className="text-muted-foreground">{messageText(t, detail)}</Text>}
    </div>
    {retry && <Button type="button" size="sm" variant="ghost" loading={retrying}
      onClick={retry}><Icon icon={icons.action.refresh} />{t('common.actions.retry')}</Button>}
  </div>
}
export function NotFound({ title, detail }: { title: string; detail: string }): UI {
  const { t } = useTranslation('dashboard')
  return <Container className="grid max-w-lg justify-items-start gap-2 p-4">
    <Heading level="h1" className="wrap-anywhere">{title}</Heading>
    <Text size="small" className="wrap-anywhere text-muted-foreground">{detail}</Text>
    <Button nativeButton={false} render={<Link to={dashboardRoutes.home} />} size="sm" variant="secondary"><Icon icon={icons.navigation.back} />{t('navigation.backToDashboard')}</Button>
  </Container>
}

export function DocumentSkeleton(): UI {
  const { t } = useTranslation('dashboard')
  return <div className="grid min-w-0 gap-3" role="status" aria-label={t('editor.fields.loadingContent')}>
    <div className="py-2"><Skeleton className="h-7 w-48 max-w-full" /></div>
    <div className="flex min-h-12 items-center justify-between gap-3 border-b border-border py-2">
      <Skeleton className="h-6 w-24" /><Skeleton className="h-8 w-40 max-w-[50%]" />
    </div>
    <div className="mx-auto w-full max-w-[920px]">
      {Array.from({ length: 5 }, (_, index) => <div key={index} className="grid gap-2 py-3">
        <Skeleton className="h-4 w-24" /><Skeleton className="h-8 w-full" />
      </div>)}
    </div>
  </div>
}
