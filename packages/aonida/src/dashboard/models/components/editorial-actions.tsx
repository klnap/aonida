import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import type { DashboardClient } from '../../api/client.js'
import { useBootstrap } from '../../api/dashboard-queries.js'
import { icons } from '../../components/icons.js'
import { Icon } from '../../components/ui/icon.js'
import { Button, IconButton } from '../../components/ui/button.js'
import { FocusModal } from '../../components/ui/focus-modal.js'
import { Input } from '../../components/ui/input.js'
import { Textarea } from '../../components/ui/textarea.js'

const symbols = {
  submit: icons.action.send, approve: icons.action.resolve, 'request-changes': icons.action.reply,
  resubmit: icons.action.reopen, cancel: icons.action.remove, reassign: icons.action.move,
}
type Action = keyof typeof symbols
type Scope = { model: string; documentId: string; locale: string | null }
type State = { submit: boolean; joint: boolean; run?: {
  id: string; version: number; status: string; round: number; step?: string; candidateStatus: string
  stepUnstaffed: boolean; permittedActions: Action[]
} }
type Toolbar = { name: 'reviews.toolbar'; input: { _input: Scope }; output: { _output: State } }
type ReviewEvent = { requestId: string; action: Action; round: number; at: string; stepId?: string; reason?: string }
type ReviewRun = { name: 'reviews.getRun'; input: { _input: { id: string } }; output: { _output: {
  events: ReviewEvent[]; definition: { steps: { id: string; name: string }[] }
} } }

export function EditorialActions({ client, scope, revision, disabled, locales }: {
  client: DashboardClient; scope: Scope; revision: number; disabled: boolean; locales: string[]
}) {
  const { t } = useTranslation('dashboard')
  const bootstrap = useBootstrap().data
  const allowed = bootstrap?.dashboardModules?.includes('reviews') &&
    (bootstrap.administrator || bootstrap.permissions?.includes('editorial:participate'))
  const state = useQuery({
    queryKey: ['dashboard', 'editorial-workflows', bootstrap?.sessionRow, bootstrap?.accessScope, scope, revision],
    queryFn: ({ signal }) => client.execute<Toolbar>('reviews.toolbar', scope, { signal }),
    enabled: !!allowed, retry: false, gcTime: 0,
  })
  const history = useQuery({
    queryKey: ['dashboard', 'editorial-workflow-history', bootstrap?.sessionRow, bootstrap?.accessScope, state.data?.run?.id, state.data?.run?.version],
    queryFn: ({ signal }) => client.execute<ReviewRun>('reviews.getRun', { id: state.data!.run!.id }, { signal }),
    enabled: !!allowed && !!state.data?.run?.id, retry: false, gcTime: 0,
  })
  const [dialog, setDialog] = useState<{ action: Action; state: State }>()
  const [detail, setDetail] = useState('')
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  if (!allowed || !state.data) return null
  const view = state.data
  const actions: Action[] = view.submit ? ['submit'] : view.run?.permittedActions ?? []
  const label = (action: Action) => t(`editor.document.workflow.${action}`)
  async function apply() {
    if (!dialog || pending || disabled) return
    const { action, state: snapshot } = dialog
    const run = snapshot.run
    if (action !== 'submit' && !run) return
    setPending(true)
    try {
      await client.execute('reviews.decide', action === 'submit'
        ? { ...scope, id: crypto.randomUUID(), action, ...(snapshot.joint && { locale: null, locales: [...locales].sort() }) }
        : { action, id: run!.id, expectedVersion: run!.version,
          ...(action === 'reassign' && { targetUserId: detail.trim() }),
          ...((action === 'request-changes' || action === 'cancel') && detail.trim() && { reason: detail.trim() }) })
      setFailed(false)
    } catch { setFailed(true) }
    finally {
      setDialog(undefined)
      setDetail('')
      await state.refetch()
      setPending(false)
    }
  }
  return <>
    {view.run && !history.isError && history.data && history.data.events.length > 0 && <details className="basis-full text-sm">
      <summary className="cursor-pointer">{t('editor.document.workflow.timeline')}</summary>
      <ol aria-label={t('editor.document.workflow.timeline')} className="mt-2 grid gap-2">
        {history.data.events.map((event, index) => {
          const step = event.stepId && history.data.definition.steps.find(item => item.id === event.stepId)
          return <li key={event.requestId ?? index} className="grid gap-1">
            <span>{t('editor.document.workflow.timelineItem', { action: t(`editor.document.workflow.events.${event.action}`), round: event.round })}</span>
            {step && <span>{step.name}</span>}
            {event.reason && <span>{t('editor.document.workflow.reason')}: {event.reason}</span>}
            <time dateTime={event.at}>{new Date(event.at).toLocaleString()}</time>
          </li>
        })}
      </ol>
    </details>}
    {view.run?.stepUnstaffed && <span role="status">{t('editor.document.workflow.unstaffed')}</span>}
    {view.run?.candidateStatus === 'unavailable' && <span role="status">{t('editor.document.workflow.unavailable')}</span>}
    {failed && <span role="alert">{t('editor.document.workflow.failed')}</span>}
    {actions.map(action => <IconButton key={action} type="button" variant="ghost" size="small"
      disabled={disabled || pending || state.isFetching || state.isError} aria-label={label(action)} title={label(action)}
      onClick={() => setDialog({ action, state: view })}><Icon icon={symbols[action]} /></IconButton>)}
    {dialog && <FocusModal open onOpenChange={open => { if (!open && !pending) { setDialog(undefined); setDetail('') } }}>
      <FocusModal.Content>
        <FocusModal.Header><FocusModal.Title>{label(dialog.action)}</FocusModal.Title></FocusModal.Header>
        <FocusModal.Body><div className="mx-auto grid max-w-xl gap-4 p-6">
          <FocusModal.Description>{dialog.state.run?.step} {t('editor.document.workflow.confirm', {
            revision, scope: dialog.state.joint ? locales.join(', ') : scope.locale ?? scope.model,
          })}</FocusModal.Description>
          {dialog.action === 'reassign' && <label>{t('editor.document.workflow.assignee')}
            <Input value={detail} maxLength={160} onChange={event => setDetail(event.target.value)} /></label>}
          {(dialog.action === 'request-changes' || dialog.action === 'cancel') && <label>{t('editor.document.workflow.reason')}
            <Textarea value={detail} maxLength={2000} onChange={event => setDetail(event.target.value)} /></label>}
          <Button type="button" loading={pending} disabled={disabled || dialog.action === 'reassign' && !detail.trim()}
            onClick={() => void apply()}>{label(dialog.action)}</Button>
        </div></FocusModal.Body>
      </FocusModal.Content>
    </FocusModal>}
  </>
}
