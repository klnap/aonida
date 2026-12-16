import { Icon } from './ui/icon.js'
import { icons } from './icons.js'
import { useTranslation } from 'react-i18next'
import { Component, useEffect } from 'react'
import type { PropsWithChildren } from 'react'
import { useRouter } from '@tanstack/react-router'
import type { ErrorComponentProps } from '@tanstack/react-router'
import { Button } from './ui/button.js'
import { Container } from './ui/surface.js'
import { Heading } from './ui/typography.js'

type DashboardHotContext = {
  on(event: 'vite:afterUpdate', handler: (payload: { updates: { type: string }[] }) => void): void
  off(event: 'vite:afterUpdate', handler: (payload: { updates: { type: string }[] }) => void): void
}

function DashboardError({ retry }: { retry: () => void }) {
  const { t } = useTranslation('dashboard')
  useEffect(() => {
    const hot = (import.meta as ImportMeta & { hot?: DashboardHotContext }).hot
    if (!hot) return
    let timer: ReturnType<typeof setTimeout> | undefined
    function recover({ updates }: { updates: { type: string }[] }) {
      if (!updates.some(update => update.type === 'js-update')) return
      clearTimeout(timer)
      // Give React Fast Refresh time to replace component implementations first.
      timer = setTimeout(retry, 50)
    }
    hot.on('vite:afterUpdate', recover)
    return () => {
      clearTimeout(timer)
      hot.off('vite:afterUpdate', recover)
    }
  }, [retry])

  return <section aria-labelledby="dashboard-error-title" className="mx-auto grid min-h-48 w-full max-w-md place-items-center px-3 py-8">
    <Container className="grid gap-3">
      <Heading id="dashboard-error-title" level="h1" role="alert">{t('errors.unexpected')}</Heading>
      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={retry}><Icon icon={icons.action.refresh} />{t('common.actions.retry')}</Button>
        <Button type="button" variant="secondary" onClick={() => window.location.reload()}><Icon icon={icons.action.refresh} />{t('errors.reloadPage')}</Button>
      </div>
    </Container>
  </section>
}

export class DashboardErrorBoundary extends Component<PropsWithChildren, { failed: boolean }> {
  override state = { failed: false }

  static getDerivedStateFromError() { return { failed: true } }

  override render() {
    return this.state.failed
      ? <DashboardError retry={() => this.setState({ failed: false })} />
      : this.props.children
  }
}

export function DashboardRouteError({ reset }: ErrorComponentProps) {
  const router = useRouter()
  return <DashboardError retry={() => {
    // Load failures need fresh route data. Render failures only need a boundary reset.
    if (router.state.matches.some(match => match.status === 'error')) {
      void router.invalidate({ filter: match => match.status === 'error' })
    } else {
      reset()
    }
  }} />
}
