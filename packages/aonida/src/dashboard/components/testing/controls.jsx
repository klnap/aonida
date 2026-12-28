import { useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button, IconButton } from '../ui/button.js'
import { Dialog } from '../ui/dialog.js'
import { DropdownMenu } from '../ui/dropdown-menu.js'
import { Field, FieldLabel, FieldDescription, FieldError } from '../ui/field.js'
import { Input } from '../ui/input.js'
import { Select } from '../ui/select.js'
import { Tabs } from '../ui/tabs.js'

function Controls() {
  const [changes, change] = useState(0)
  const [status, select] = useState('Draft')
  const [submits, submit] = useState(0)
  const [removed, remove] = useState(false)
  const fallback = useRef(null)
  const trigger = useRef(null)
  return <form onSubmit={event => { event.preventDefault(); submit(n => n + 1) }}>
    <Field>
      <FieldLabel htmlFor="title">Title</FieldLabel>
      <Input id="title" ref={fallback} aria-invalid="true" aria-describedby="hint problem" />
      <FieldDescription id="hint">Use plain text.</FieldDescription>
      <FieldError id="problem">A title is required.</FieldError>
    </Field>
    {['manual', 'automatic'].map(mode =>
      <Tabs key={mode} default="a" activationMode={mode} onChange={() => change(n => n + 1)}>
        <Tabs.Tab name="a" label={mode + ' A'}>First</Tabs.Tab>
        <Tabs.Tab name="b" label={mode + ' B'}>Second</Tabs.Tab>
      </Tabs>)}
    <Dialog>
      {!removed && <Dialog.Trigger ref={trigger}>Edit status</Dialog.Trigger>}
      <Dialog.Content finalFocus={() => trigger.current ?? fallback.current}>
        <Dialog.Title>Publication</Dialog.Title>
        <Select value={status} onValueChange={value => { select(value); change(n => n + 1) }}>
          <Select.Trigger aria-label="Status"><Select.Value /></Select.Trigger>
          <Select.Content>
            <Select.Item value="Draft">Draft</Select.Item>
            <Select.Item value="Public">Public</Select.Item>
          </Select.Content>
        </Select>
        <DropdownMenu>
          <DropdownMenu.Trigger>Actions</DropdownMenu.Trigger>
          <DropdownMenu.Content>
            <DropdownMenu.Item onClick={() => change(n => n + 1)}>Duplicate</DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu>
        <Button type="button" onClick={() => remove(true)}>Remove trigger</Button>
      </Dialog.Content>
    </Dialog>
    <Button type="submit" loading={submits > 0}>Save</Button>
    <IconButton type="submit" aria-label="Confirm" loading={submits > 0}>✓</IconButton>
    <output>{changes}/{submits}</output>
  </form>
}

createRoot(document.querySelector('main')).render(<Controls />)
