import { useEffect, useRef, useState } from 'react'
import { DashboardRequestError, useBootstrap, useDashboardClient, useInvalidateDocument } from 'aonida/dashboard'
import type { DashboardFindResult, DashboardInjectionContext } from 'aonida/dashboard'
import { Button } from 'aonida/ui'
import { Clock } from 'aonida/icons'
import type { ComponentType } from 'react'
import type { z } from 'zod'
import type { dispatch } from '../operations/dispatch.js'
import type { shipOrder } from '../operations/ship-order.operation.js'

export function OrderTimeline({ context }: { context: DashboardInjectionContext }) {
  const { data } = useBootstrap()
  if (context.model !== 'order' || !context.documentId || context.stage !== 'draft' || !data) return null
  const canShip = !!data.mutationsAllowed && !!(data.administrator || ['orders:ship', 'field.order.state:read',
    'model.orderactivity:read', 'field.orderactivity.order:read', 'field.orderactivity.message:read']
    .every(grant => data.permissions?.includes(grant)))
  return <Activity key={JSON.stringify([data.sessionRow, data.accessScope, context.documentId])}
    orderId={context.documentId} revision={context.revision} canShip={canShip} />
}

type Dispatch = z.output<typeof dispatch>
export type ShipmentForm = {
  pending: boolean
  retry: boolean
  submit(input?: Dispatch): void
}
export function Activity({ orderId, revision, canShip, savedPending, form: Form, refreshOrder }: {
  orderId: string; revision: number | undefined; canShip: boolean
  savedPending?: boolean
  form?: ComponentType<ShipmentForm>
  refreshOrder?: () => void
}) {
  const client = useDashboardClient()
  const invalidate = useInvalidateDocument()
  const [page, setPage] = useState(1)
  const [refresh, setRefresh] = useState(0)
  const [result, setResult] = useState<DashboardFindResult | null>()
  const [eligible, setEligible] = useState(false)
  const [message, setMessage] = useState('')
  const [pending, setPending] = useState(false)
  const active = useRef<AbortController | null>(null)
  const intent = useRef<{ key: string; version: number; dispatch?: Dispatch } | null>(null)

  useEffect(() => () => active.current?.abort(), [])
  useEffect(() => {
    const controller = new AbortController()
    setResult(undefined)
    setEligible(false)
    const { signal } = controller
    if (savedPending !== undefined) setEligible(savedPending)
    else if (canShip) client.getDocument('order', orderId, undefined, signal).then(({ document }) => {
      if (!signal.aborted) setEligible(document?.state === 'pending' && document.version === revision)
    }, () => { if (!signal.aborted) setMessage('Check access and reopen the order.') })
    client.listDocuments('orderActivity', {
      filters: { order: orderId }, sort: 'createdAt', stage: 'draft', pagination: { mode: 'page', page, limit: 20, total: true },
    }, signal).then(
      data => { if (!signal.aborted) setResult(data) },
      () => { if (!signal.aborted) setResult(null) },
    )
    return () => controller.abort()
  }, [client, orderId, page, revision, refresh, canShip, savedPending])

  async function ship(dispatch?: Dispatch) {
    if (active.current || !revision || !canShip) return
    const controller = active.current = new AbortController()
    const request = intent.current ??= { key: crypto.randomUUID(), version: revision, ...(dispatch && { dispatch }) }
    setPending(true)
    setMessage('')
    try {
      const receipt = await client.execute<typeof shipOrder>('orders.shipOrder',
        { id: orderId, expectedVersion: request.version, ...(request.dispatch && { dispatch: request.dispatch }) }, { idempotencyKey: request.key, signal: controller.signal })
      if (controller.signal.aborted) return
      intent.current = null
      setMessage(Form ? 'Shipment confirmed.' : 'Shipment confirmed. Reopen the order to view the saved state.')
      refreshOrder?.()
      setEligible(false)
      setPage(1)
      if (!refreshOrder) setRefresh(count => count + 1)
      void invalidate('order', receipt.orderId)
      void invalidate('orderActivity', receipt.activityId)
    } catch (error) {
      if (controller.signal.aborted) return
      if (error instanceof DashboardRequestError && error.status === 409 && error.code !== 'OPERATION_IN_PROGRESS') {
        intent.current = null
        setEligible(false)
        setMessage('Order changed. Review the saved order before shipping.')
        refreshOrder?.()
        if (!refreshOrder) setRefresh(count => count + 1)
      } else if (error instanceof DashboardRequestError && [400, 401, 403, 404].includes(error.status)) {
        intent.current = null
        setEligible(false)
        setMessage('Shipment unavailable. Check your access and reopen the order.')
      } else {
        setMessage('Shipment unconfirmed. Retry this same request after a short wait.')
      }
    } finally {
      active.current = null
      setPending(false)
    }
  }

  return <section aria-label="Order timeline" className="space-y-3">
    <h3 className="flex items-center gap-2"><Clock aria-hidden /> Order timeline</h3>
    {canShip && (eligible || intent.current) && (Form
      ? <Form pending={pending} retry={!!intent.current && !pending} submit={ship} />
      : <Button type="button" disabled={pending} loading={pending}
      onClick={() => void ship()}>{intent.current ? 'Retry shipment' : 'Ship order'}</Button>)}
    {message && <p role="status">{message}</p>}
    {result === null ? <p>Activity unavailable.</p> : !result ? <p>Loading activity…</p> : <>
      {!result.results.length && <p>No activity yet.</p>}
      <ol className="space-y-2">{result.results.map(entry => <li key={entry.id}>
        <time dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleString()}</time>
        {' · '}{String(entry.message)}
      </li>)}</ol>
      {page > 1 && <Button type="button" onClick={() => setPage(page - 1)}>Previous</Button>}
      {result.pagination && result.pagination.mode === 'page' && page < (result.pagination.total?.pages ?? 1) &&
        <Button type="button" onClick={() => setPage(page + 1)}>Next</Button>}
    </>}
  </section>
}
