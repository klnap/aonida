import { useState } from 'react'
import { Dashboard, DetailView, Form, ListView, Page, Slot, useDetailView, useListView } from 'aonida/dashboard'
import { Button } from 'aonida/ui'

// The consuming application owns its generated package imports.
interface Facades {
  auth: { useCan(permission: string): boolean }
  loans: {
    useStatistics(input: Record<string, never>): { data?: number; isError: boolean }
    useApprove(): { mutate(input: { id: string; expectedVersion: number }): void; isPending: boolean }
  }
}

export function loansDashboard({ auth, loans }: Facades) {
  function Count() {
    const count = loans.useStatistics({})
    return <span>Loan count: {count.isError ? 'Unavailable' : count.data ?? '…'}</span>
  }

  function Summary() {
    return auth.useCan('loans:statistics') ? <Count /> : null
  }

  function Approve() {
    const { document } = useDetailView()
    const mutation = loans.useApprove()
    const allowed = auth.useCan('loans:approve')
    const version = document?.version
    if (!allowed || document?.decision !== 'pending' || !version) return null
    return <Button type="button" disabled={mutation.isPending}
      onClick={() => mutation.mutate({ id: document.id, expectedVersion: version })}>Approve loan</Button>
  }

  function LoanEditor({ id }: { id: string }) {
    return <DetailView.Root model="loan" id={id}>
      <Form>
        <Page>
          <Page.Header><Page.Title /><Page.Controls><Approve /></Page.Controls></Page.Header>
          <Page.Main><Form.Field name="title" /></Page.Main>
          <Form.Footer><Form.Submit /></Form.Footer>
        </Page>
      </Form>
    </DetailView.Root>
  }

  function Records() {
    const { result } = useListView()
    const [selected, select] = useState<string>()
    return <div>
      <ul>{result.results.map(item => <li key={item.id}>
        <Button type="button" onClick={() => select(item.id)}>{String(item.title)}</Button>
      </li>)}</ul>
      {selected && <LoanEditor id={selected} />}
    </div>
  }

  function Lending() {
    return <Page>
      <Page.Header><Page.Title>Loan desk</Page.Title><Slot name="module.loans.summary" /></Page.Header>
      <Page.Main><ListView.Root model="loan"><Records /></ListView.Root></Page.Main>
    </Page>
  }

  return Dashboard({
    id: 'loans',
    pages: [{ id: 'lending', path: '/lending', label: 'Loan desk', component: Lending,
      available: ({ administrator, permissions }) => administrator === true || permissions?.includes('loans:statistics') === true }],
    ownsSlots: ['module.loans.summary'],
    slots: {
      'module.loans.summary': { id: 'summary', component: Summary, permission: 'loans:statistics' },
      'collection.toolbar': { id: 'counter', model: 'loan', component: Summary, permission: 'loans:statistics' },
      'document.actions': { id: 'approve', model: 'loan', component: Approve, permission: 'loans:approve' },
    },
    homeWidgets: [{ id: 'count', label: 'modules.loans.count', component: Summary }],
  })
}
