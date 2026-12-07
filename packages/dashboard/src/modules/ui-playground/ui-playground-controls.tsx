import { useDashboardToast } from '../../components/dashboard-toast.js'
import { message } from '../../i18n/errors.js'
import { Shortcut } from '../../components/shortcut.js'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Alert, Avatar, Badge, Button, Calendar, Checkbox, Code, CodeBlock, Container, Copy, CurrencyInput,
  DatePicker, Divider, Heading, Hint, IconBadge, IconButton, InlineTip, Input, Label,
  OtpInput, RadioGroup, Select, Skeleton, StatusBadge, Switch, Text, Textarea, Tooltip, toast,
} from '@medusajs/ui'
import { InformationCircle, Plus, XMark } from '@medusajs/icons'

export function PlaygroundControls() {
  const { t } = useTranslation('dashboard')
  const dashboardToast = useDashboardToast()
  const [lastAction, setLastAction] = useState<string>()
  const [pending, setPending] = useState(false)
  const label = (key: string) => t(`developer.uiPlayground.controls.${key}`)
  return <>
    <Container className="grid gap-6 p-4 sm:p-6">
      <div className="grid gap-1"><Heading level="h2">{label('actions')}</Heading><Text size="small" className="text-ui-fg-subtle">{label('actionsDescription')}</Text></div>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="large" onClick={() => setLastAction('primary')}>{label('primary')}</Button>
        <Button variant="secondary" onClick={() => setLastAction('secondary')}>{label('secondary')}</Button>
        <Button size="small" variant="transparent" onClick={() => setLastAction('transparent')}>{label('transparent')}</Button>
        <Button variant="danger" onClick={() => setLastAction('danger')}>{label('danger')}</Button>
        <Button isLoading>{label('loading')}</Button><Button disabled>{label('disabled')}</Button>
        <Tooltip content={label('add')}><IconButton aria-label={label('add')} onClick={() => setLastAction('add')}><Plus aria-hidden /></IconButton></Tooltip>
        <Tooltip content={label('dismiss')}><IconButton aria-label={label('dismiss')} variant="transparent" onClick={() => setLastAction(undefined)}><XMark aria-hidden /></IconButton></Tooltip>
      </div>
      {lastAction && <Text role="status" size="small">{t('developer.uiPlayground.controls.actionSelected', { action: label(lastAction) })}</Text>}
      <Divider />
      <div className="grid gap-3"><Heading level="h3">{label('status')}</Heading><div className="flex flex-wrap gap-2">
        <Badge>{label('draft')}</Badge><Badge color="green">{label('published')}</Badge><Badge color="orange">{label('modified')}</Badge>
        <StatusBadge color="green">{label('published')}</StatusBadge><StatusBadge color="orange">{label('modified')}</StatusBadge><StatusBadge color="red">{label('failed')}</StatusBadge>
        <StatusBadge color="blue">{t('common.status.saving')}</StatusBadge>
        <Avatar fallback="ED" /><IconBadge><InformationCircle aria-hidden /></IconBadge>
      </div></div>
      <Divider />
      <div className="grid gap-3"><Heading level="h3">{label('feedback')}</Heading>
        <Alert variant="info" dismissible>{label('info')}</Alert>
        <Alert variant="error">{label('error')}</Alert>
        <Hint>{label('hint')}</Hint><InlineTip label={label('tip')}>{label('tipDetail')}</InlineTip>
        <div className="flex flex-wrap gap-2">
          <Button size="small" onClick={() => dashboardToast.success(message('developer.uiPlayground.controls.successToast'))}>{label('successToast')}</Button>
          <Button size="small" variant="secondary" onClick={() => dashboardToast.error(message('developer.uiPlayground.controls.errorToast'))}>{label('errorToast')}</Button>
          <Button size="small" variant="transparent" onClick={() => toast.info(label('infoToast'))}>{label('nativeToast')}</Button>
          <Button size="small" variant="transparent" onClick={() => dashboardToast.warning(message('developer.uiPlayground.controls.warningToast'))}>{label('warningToast')}</Button>
          <Button size="small" variant="transparent" aria-pressed={pending} onClick={() => setPending(value => !value)}>{label('showPending')}</Button>
          {pending && <Button size="small" isLoading aria-busy>{t('common.status.saving')}</Button>}
        </div>
      </div>
    </Container>
    <Container className="grid gap-6 p-4 sm:p-6">
      <div className="grid gap-1"><Heading level="h2">{label('display')}</Heading><Text size="small" className="text-ui-fg-subtle">{label('displayDescription')}</Text></div>
      <div className="flex flex-wrap items-center gap-3">
        <Skeleton className="h-8 w-40" /><Skeleton className="h-8 w-24" />
        <Code>{label('code')}</Code><Shortcut shortcut="Mod+K" /><Shortcut shortcut={["G", "H"]} /><Shortcut shortcut="Mod+Shift+R" /><Shortcut commandBarShortcut="Escape" />
        <Copy content="fixture-article-materials" aria-label={label('copy')} />
      </div>
      <CodeBlock snippets={[
        { label: 'query.json', language: 'json', code: '{\n  "operation": "find",\n  "collection": "articles",\n  "select": { "title": true }\n}' },
        { label: 'query.ts', language: 'typescript', code: 'const query = {\n  operation: "find",\n  collection: "articles",\n  select: { title: true },\n}' },
      ]}><CodeBlock.Header /><CodeBlock.Body /></CodeBlock>
    </Container>
  </>
}

export function PlaygroundForms() {
  const { t } = useTranslation('dashboard')
  const [checked, setChecked] = useState(true)
  const [active, setActive] = useState(false)
  const [choice, setChoice] = useState('draft')
  const [search, setSearch] = useState('')
  const [value, setValue] = useState('24.00')
  const [date, setDate] = useState<Date | null>(null)
  const [otp, setOtp] = useState('')
  const [name, setName] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [enabled, setEnabled] = useState(true)
  const label = (key: string) => t(`developer.uiPlayground.controls.${key}`)
  const error = submitted && name.trim().length < 3 ? label('validation') : undefined
  return <>
    <Container className="grid gap-6 p-4 sm:p-6">
      <div className="grid gap-1"><Heading level="h2">{label('inputs')}</Heading><Text size="small" className="text-ui-fg-subtle">{label('inputsDescription')}</Text></div>
      <div className="grid max-w-3xl gap-4 sm:grid-cols-2">
        <div className="grid gap-1"><Label htmlFor="playground-search">{label('search')}</Label><Input id="playground-search" type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder={label('searchPlaceholder')} /></div>
        <div className="grid gap-1"><Label htmlFor="playground-disabled">{label('disabled')}</Label><Input id="playground-disabled" disabled value={label('disabledValue')} /></div>
        <div className="grid gap-1 sm:col-span-2"><Label htmlFor="playground-textarea">{label('description')}</Label><Textarea id="playground-textarea" rows={3} placeholder={label('descriptionPlaceholder')} /></div>
        <div className="flex items-center gap-3"><Checkbox id="playground-checkbox" checked={checked} onCheckedChange={state => setChecked(state === true)} /><Label htmlFor="playground-checkbox">{label('checkbox')} · {checked ? label('on') : label('off')}</Label></div>
        <div className="flex items-center gap-3"><Switch id="playground-switch" checked={active} onCheckedChange={setActive} /><Label htmlFor="playground-switch">{label('switch')} · {active ? label('on') : label('off')}</Label></div>
      </div>
      <Divider />
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-2"><Label id="playground-radio-label">{label('radio')}</Label><RadioGroup aria-labelledby="playground-radio-label" value={choice} onValueChange={setChoice}>
          <div className="flex items-center gap-2"><RadioGroup.Item id="playground-radio-draft" value="draft" /><Label htmlFor="playground-radio-draft">{label('draft')}</Label></div><div className="flex items-center gap-2"><RadioGroup.Item id="playground-radio-published" value="published" /><Label htmlFor="playground-radio-published">{label('published')}</Label></div>
        </RadioGroup></div>
        <div className="grid gap-2"><Label htmlFor="playground-select">{label('select')}</Label><Select value={choice} onValueChange={setChoice}>
          <Select.Trigger id="playground-select"><Select.Value /></Select.Trigger><Select.Content>
            <Select.Item value="draft">{label('draft')}</Select.Item><Select.Item value="published">{label('published')}</Select.Item>
          </Select.Content></Select></div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-2"><Label id="playground-otp-label">{label('otp')}</Label><OtpInput role="group" value={otp} onChange={setOtp} length={6} aria-labelledby="playground-otp-label" /></div>
        <div className="grid gap-2"><Label htmlFor="playground-currency">{label('currency')}</Label><CurrencyInput id="playground-currency" value={value} onValueChange={next => setValue(next ?? '')} symbol="$" code="USD" /></div>
        <div className="grid gap-2"><Label>{label('date')}</Label><DatePicker aria-label={label('date')} value={date} onChange={setDate} /></div>
        <div className="grid gap-2"><Label>{label('calendar')}</Label><Calendar aria-label={label('calendar')} value={date} onChange={setDate} /></div>
      </div>
    </Container>
    <Container className="grid gap-5 p-4 sm:p-6">
      <div className="grid gap-1"><Heading level="h2">{label('form')}</Heading><Text size="small" className="text-ui-fg-subtle">{label('formDescription')}</Text></div>
      <form className="grid max-w-xl gap-4" onSubmit={event => { event.preventDefault(); setSubmitted(true) }}>
        <div className="grid gap-1"><Label htmlFor="playground-form-name">{label('name')}</Label>
          <Input id="playground-form-name" value={name} onChange={event => setName(event.target.value)} aria-invalid={Boolean(error)} aria-describedby={error ? 'playground-form-error' : undefined} />
          {error && <Text id="playground-form-error" size="small" className="text-ui-fg-error" role="alert">{error}</Text>}
        </div>
        <div className="flex items-center gap-3"><Switch id="playground-form-enabled" checked={enabled} onCheckedChange={setEnabled} /><Label htmlFor="playground-form-enabled">{label('enabled')}</Label></div>
        <div className="flex flex-wrap gap-2"><Button type="submit">{label('validate')}</Button><Button type="button" variant="secondary" onClick={() => { setName(''); setSubmitted(false); setEnabled(true) }}>{label('reset')}</Button></div>
        {submitted && !error && <Alert variant="success">{label('valid')}</Alert>}
      </form>
    </Container>
  </>
}
