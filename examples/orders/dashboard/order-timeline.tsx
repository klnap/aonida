import { useEffect, useState } from 'react'
import { useDashboardClient } from 'aonida/dashboard'
import type { DashboardFindResult, DashboardInjectionContext } from 'aonida/dashboard'
import { Button } from 'aonida/ui'
import { Clock } from 'aonida/icons'

export function OrderTimeline({ context }: { context: DashboardInjectionContext }) {
  // Activity belongs to the working order. Never mix it into a published preview.
  if (context.model !== 'order' || !context.documentId || context.stage !== 'draft') return null
  return <Activity key={context.documentId} orderId={context.documentId} revision={context.revision} />
}

function Activity({ orderId, revision }: { orderId: string; revision: number | undefined }) {
  const client = useDashboardClient()
  const [page, setPage] = useState(1)
  const [result, setResult] = useState<DashboardFindResult | null>()
  useEffect(() => {
    const controller = new AbortController()
    setResult(undefined)
    client.listDocuments('orderActivity', {
      filters: { order: orderId }, sort: 'createdAt', stage: 'draft', page, limit: 20,
    }, controller.signal).then(
      data => { if (!controller.signal.aborted) setResult(data) },
      () => { if (!controller.signal.aborted) setResult(null) },
    )
    return () => controller.abort()
  }, [client, orderId, page, revision])

  return <section aria-label="Order timeline" className="space-y-3">
    <h3 className="flex items-center gap-2"><Clock aria-hidden /> Order timeline</h3>
    {result === null ? <p>Activity unavailable.</p> : !result ? <p>Loading activity…</p> : <>
      {!result.docs.length && <p>No activity yet.</p>}
      <ol className="space-y-2">{result.docs.map(entry => <li key={entry.id}>
        <time dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleString()}</time>
        {' · '}{String(entry.message)}
      </li>)}</ol>
      {page > 1 && <Button onClick={() => setPage(page - 1)}>Previous</Button>}
      {page < result.totalPages && <Button onClick={() => setPage(page + 1)}>Next</Button>}
    </>}
  </section>
}
