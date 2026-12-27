import { Link, useBlocker } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { dashboardRoutes, useBootstrap, useDashboardClient } from 'aonida/dashboard'
import { Button, Drawer, Field, FieldLabel, FieldError, Input, Page, Section, Table, TableBody,
  TableCell, TableHead, TableHeader, TableRow, Textarea, useDashboardPrompt } from 'aonida/ui'
import { dispatch } from '../operations/dispatch.js'
import { Activity, type ShipmentForm } from './order-timeline.js'

const params = { extension: 'orders', contribution: 'dispatch' }

export default function DispatchQueue() {
  const client = useDashboardClient()
  const { data: user } = useBootstrap()
  const [page, setPage] = useState(1)
  const [pending, setPending] = useState(true)
  const list = useQuery({
    queryKey: ['dashboard', 'collection', 'order', 'dispatch', user?.sessionRow, user?.accessScope, page, pending],
    queryFn: ({ signal }) => client.listDocuments('order', {
      stage: 'draft', pagination: { mode: 'page', page, limit: 10, total: true },
      ...(pending && { filters: { state: 'pending' } }),
    }, signal),
    retry: false,
  })
  const pagination = list.data?.pagination
  return <Page>
    <Page.Header><div><Page.Title>Dispatch queue</Page.Title><Page.Description>Review the saved order before handing it to the carrier.</Page.Description></div></Page.Header>
    <Page.Main>
      <Section>
        <Section.Header><Section.Title>{pending ? 'Awaiting shipment' : 'All orders'}</Section.Title>
          <Button onClick={() => { setPage(1); setPending(!pending) }}>{pending ? 'Show all orders' : 'Pending only'}</Button>
        </Section.Header>
        {list.isError ? <Section.Body>Cannot load orders. Check your access.</Section.Body>
          : !list.data ? <Section.Body>Loading orders…</Section.Body>
          : !list.data.results.length ? <Section.Body>No matching orders.</Section.Body>
          : <Table>
            <TableHeader><TableRow><TableHead>Order</TableHead><TableHead>State</TableHead></TableRow></TableHeader>
            <TableBody>{list.data.results.map(row => <TableRow key={row.id}>
              <TableCell><Link to={dashboardRoutes.extensionRecord} params={{ ...params, recordId: row.id }}
                className="text-ui-fg-interactive underline">{String(row.number)}</Link></TableCell>
              <TableCell>{String(row.state)}</TableCell>
            </TableRow>)}</TableBody>
          </Table>}
        <Section.Body><Section.Row>
          <Button disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</Button>
          <span>Page {page}</span>
          <Button disabled={!pagination || pagination.mode !== 'page' || page >= (pagination.total?.pages ?? page)}
            onClick={() => setPage(page + 1)}>Next</Button>
        </Section.Row></Section.Body>
      </Section>
    </Page.Main>
  </Page>
}

export function OrderDetail({ documentId }: { documentId: string }) {
  const client = useDashboardClient()
  const { data: user } = useBootstrap()
  const query = useQuery({
    queryKey: ['orders', 'dispatch', user?.sessionRow, user?.accessScope, documentId],
    queryFn: ({ signal }) => client.getDocument('order', documentId, undefined, signal),
    retry: false,
    refetchOnWindowFocus: false,
  })
  const order = query.data?.document
  if (query.isPending) return <p>Loading order…</p>
  if (query.isError || !order) return <p>Order unavailable. Check your access or choose another order.</p>
  return <Page>
    <Page.Header><div><Page.Title>{String(order.number)}</Page.Title><Page.Description>{String(order.state)}</Page.Description></div></Page.Header>
    <Page.Main>
      <Section><Section.Body>
        <Activity key={JSON.stringify([user?.sessionRow, user?.accessScope, documentId])}
          savedPending={order.state === 'pending'} orderId={documentId} revision={order.version} canShip={!!user?.mutationsAllowed}
          form={DispatchForm} refreshOrder={() => void query.refetch()} />
      </Section.Body></Section>
    </Page.Main>
  </Page>
}

function DispatchForm({ pending, retry, submit }: ShipmentForm) {
  const [open, setOpen] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [courier, setCourier] = useState(true)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const ask = useDashboardPrompt()
  const mayLeave = async () => !pending && (!dirty || await ask(() => ({
    title: 'Discard shipment details?', description: 'You will lose your unsaved changes.',
    confirmText: 'Discard', cancelText: 'Keep editing',
  })))
  useBlocker({ disabled: !open, enableBeforeUnload: () => dirty || pending, shouldBlockFn: async () => !(await mayLeave()) })
  if (retry) return <Button onClick={() => submit()}>Retry shipment</Button>
  return <Drawer open={open} onOpenChange={async next => {
    if (!next && !await mayLeave()) return
    setDirty(false)
    setErrors({})
    setCourier(true)
    setOpen(next)
  }}>
    <Drawer.Trigger disabled={pending} render={<Button loading={pending} />}>Prepare shipment</Drawer.Trigger>
    <Drawer.Content>
      <Drawer.Header><Drawer.Title>Shipment details</Drawer.Title>
        <Drawer.Description>These details appear on the order timeline. Omit personal information.</Drawer.Description>
      </Drawer.Header>
      <Drawer.Body>
        <form id="shipment" noValidate onChange={() => setDirty(true)} onSubmit={event => {
          event.preventDefault()
          if (pending) return
          const values = Object.fromEntries(new FormData(event.currentTarget))
          const result = dispatch.safeParse({ ...values, packages: Number(values.packages) })
          if (!result.success) {
            setErrors(Object.fromEntries(result.error.issues.map(issue => [String(issue.path[0]), issue.message])))
            return
          }
          setDirty(false)
          setOpen(false)
          submit(result.data)
        }}>
          <fieldset disabled={pending} className="space-y-4">
            <Field><FieldLabel htmlFor="method">Delivery</FieldLabel>
              <select id="method" name="method" value={courier ? 'courier' : 'collection'} onChange={event => setCourier(event.target.value === 'courier')}>
                <option value="courier">Courier</option><option value="collection">Collection</option>
              </select>
            </Field>
            {courier && <Field><FieldLabel htmlFor="reference">Carrier reference</FieldLabel>
              <Input id="reference" name="reference" placeholder="AB-1234" />
              {errors.reference && <FieldError>Use 4–32 uppercase letters, digits or hyphens.</FieldError>}
            </Field>}
            <Field><FieldLabel htmlFor="packages">Packages</FieldLabel>
              <Input id="packages" name="packages" type="number" defaultValue={1} />
              {errors.packages && <FieldError>Enter 1 to 100 packages.</FieldError>}
            </Field>
            <Field><FieldLabel htmlFor="date">Dispatch date</FieldLabel>
              <Input type="date" name="date" id="date" />
              {errors.date && <FieldError>Choose a dispatch date.</FieldError>}
            </Field>
            <Field><FieldLabel htmlFor="note">Handling note</FieldLabel>
              <Textarea id="note" name="note" maxLength={120} />
            </Field>
          </fieldset>
        </form>
      </Drawer.Body>
      <Drawer.Footer><Drawer.Close render={<Button variant="secondary" />}>Cancel</Drawer.Close>
        <Button form="shipment" type="submit" disabled={pending}>Confirm shipment</Button></Drawer.Footer>
    </Drawer.Content>
  </Drawer>
}
