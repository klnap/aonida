import { useState } from 'react'
import { Dashboard, DropHandle, DropZone, type DropSource, type DropTarget, DetailView, Form, ListView, Page, Slot, useDetailView, useListView } from 'aonida/dashboard'
import { Button, Dialog, Select, Tabs } from 'aonida/ui'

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
      <Page.Header><Page.Header.Title /><Approve /></Page.Header>
      <Form>
        <Form.Main><Form.Field name="title" /></Form.Main>
        <Form.Footer><Form.Submit /></Form.Footer>
      </Form>
    </DetailView.Root>
  }

  function Records() {
    const { result } = useListView()
    const [selected, select] = useState<string>()
    const [marked, mark] = useState<string[]>([])
    const [reading, save] = useState<string[]>([])
    const ids = marked.filter(id => result.results.some(row => row.id === id))
    function add(records: readonly string[]) {
      save(previous => [...new Set([...previous, ...records])])
    }
    const source: DropSource = {
      label: 'Selected loans', items: ids.map(id => ({ kind: 'loan', id })), intents: ['assign'],
      commit: request => add(request.items.map(item => item.id)),
    }
    const target: DropTarget = {
      identity: { kind: 'reading-list', id: 'later' }, intent: 'assign', label: 'Read later',
      accepts: request => request.items.every(item => item.kind === 'loan' && ids.includes(item.id)) || 'Select visible loans',
    }
    return <div>
      <DropHandle source={source} />
      <aside><DropZone target={target}>
        <Button type="button" disabled={!ids.length} onClick={() => add(ids)}>Read later ({reading.length})</Button>
      </DropZone></aside>
      <ul>{result.results.map(item => <li key={item.id}>
        <input type="checkbox" aria-label={String(item.title)} checked={ids.includes(item.id)}
          onChange={() => mark(ids.includes(item.id) ? ids.filter(id => id !== item.id) : [...ids, item.id])} />
        <Button type="button" onClick={() => select(item.id)}>{String(item.title)}</Button>
      </li>)}</ul>
      {selected && <LoanEditor id={selected} />}
    </div>
  }

  function Lending() {
    return <Page>
      <Page.Header><Page.Header.Title>Loan desk</Page.Header.Title><Slot name="module.loans.summary" /></Page.Header>
      <ListView.Root model="loan"><Records /></ListView.Root>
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

// Compile compound controls exclusively through the installed public entry point.

export function LoanStatus({ value, update }: { value: string; update(value: string): void }) {
  return <Dialog>
    <Dialog.Trigger render={<Button />}>Edit status</Dialog.Trigger>
    <Dialog.Content>
      <Dialog.Title>Loan</Dialog.Title>
      <Tabs default="status">
        <Tabs.Tab name="status" label="Status">
          <Select value={value} onValueChange={update}>
            <Select.Trigger aria-label="Status"><Select.Value /></Select.Trigger>
            <Select.Content>
              <Select.Item value="draft">Draft</Select.Item>
              <Select.Item value="approved">Approved</Select.Item>
            </Select.Content>
          </Select>
        </Tabs.Tab>
      </Tabs>
      <Dialog.Close>Done</Dialog.Close>
    </Dialog.Content>
  </Dialog>
}
