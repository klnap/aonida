import { useAppForm, useField, useStore } from '../models/form-hooks.js'
import { revalidateLogic } from '@tanstack/react-form'
import { z } from 'zod'
import { Icon } from '../components/ui/icon.js'
import { Separator } from '../components/ui/separator.js'
import { useDashboardToast } from '../components/dashboard-toast.js'
import { DashboardMessageError, message } from '../i18n/errors.js'
import { Shortcut } from '../components/shortcut.js'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Alert } from '../components/ui/alert.js'
import { Avatar } from '../components/ui/avatar.js'
import { Badge } from '../components/ui/badge.js'
import { StatusBadge } from '../components/status-badge.js'
import { Button } from '../components/ui/button.js'
import { IconButton } from '../components/ui/button.js'
import { CurrencyInput } from '../components/ui/currency-input.js'
import { Input } from '../components/ui/input.js'
import { Combobox } from '../components/ui/combobox.js'
import { Field, FieldLabel } from '../components/ui/field.js'
import { SearchInput } from '../components/ui/search-input.js'
import { Label } from '../components/ui/label.js'
import { Checkbox } from "../components/ui/checkbox.js"
import { RadioGroup } from "../components/ui/radio-group.js"
import { Select } from "../components/ui/select.js"
import { Switch } from "../components/ui/switch.js"
import { Tooltip } from '../components/ui/tooltip.js'
import { Container } from '../components/ui/surface.js'
import { Heading } from '../components/ui/typography.js'
import { Text } from '../components/ui/typography.js'
import { Skeleton } from '../components/ui/skeleton.js'
import { Textarea } from '../components/ui/textarea.js'
import { icons } from '../components/icons.js'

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
        <Button type="button" size="lg" onClick={() => setLastAction('primary')}>{label('primary')}</Button>
        <Button type="button" variant="secondary" onClick={() => setLastAction('secondary')}>{label('secondary')}</Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setLastAction('transparent')}>{label('transparent')}</Button>
        <Button type="button" variant="destructive" onClick={() => setLastAction('danger')}><Icon icon={icons.action.delete} />{label('danger')}</Button>
        <Button type="button" loading>{label('loading')}</Button><Button type="button" disabled>{label('disabled')}</Button>
        <Tooltip content={label('add')}><IconButton size="base" aria-label={label('add')} onClick={() => setLastAction('add')}><Icon icon={icons.action.create} /></IconButton></Tooltip>
        <Tooltip content={label('dismiss')}><IconButton size="base" aria-label={label('dismiss')} variant="ghost" onClick={() => setLastAction(undefined)}><Icon icon={icons.control.close} /></IconButton></Tooltip>
      </div>
      {lastAction && <Text role="status" size="small">{t('developer.uiPlayground.controls.actionSelected', { action: label(lastAction) })}</Text>}
      <Separator />
      <div className="grid gap-3"><Heading level="h3">{label('status')}</Heading><div className="flex flex-wrap gap-2">
        <Badge>{label('draft')}</Badge><Badge color="green">{label('published')}</Badge><Badge color="orange">{label('modified')}</Badge>
        <StatusBadge color="green">{label('published')}</StatusBadge><StatusBadge color="orange">{label('modified')}</StatusBadge><StatusBadge color="red">{label('failed')}</StatusBadge>
        <StatusBadge color="blue">{t('common.status.saving')}</StatusBadge>
        <Avatar fallback="ED" />
      </div></div>
      <Separator />
      <div className="grid gap-3"><Heading level="h3">{label('feedback')}</Heading>
        <Alert variant="info">{label('info')}</Alert>
        <Alert variant="destructive">{label('error')}</Alert>
        <Text size="small">{label('tipDetail')}</Text>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" onClick={() => dashboardToast.success(message('developer.uiPlayground.controls.successToast'))}>{label('successToast')}</Button>
          <Button type="button" size="sm" variant="secondary" onClick={() => dashboardToast.error(message('developer.uiPlayground.controls.errorToast'))}>{label('errorToast')}</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => toast.info(label('infoToast'))}>{label('nativeToast')}</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => dashboardToast.warning(message('developer.uiPlayground.controls.warningToast'))}>{label('warningToast')}</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => toast(label('defaultToast'), { description: label('toastDescription') })}>{label('defaultToast')}</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => {
            toast.promise(new Promise<void>(resolve => window.setTimeout(resolve, 1200)), {
              id: 'ui-playground-toast',
              loading: label('toastLoading'),
              success: label('successToast'),
              error: label('errorToast'),
            })
          }}>{label('loadingToast')}</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => dashboardToast.info(message('developer.uiPlayground.controls.actionToastTitle'), {
            description: message('developer.uiPlayground.controls.actionToastDescription'),
            contextAction: {
              label: message('common.actions.undo'),
              run: () => new Promise<void>(resolve => window.setTimeout(resolve, 800)),
              success: message('developer.uiPlayground.controls.actionToastSuccess'),
            },
          })}>{label('actionableToast')}</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => dashboardToast.error(message('developer.uiPlayground.controls.actionToastFailed'), {
            contextAction: {
              label: message('common.actions.retry'),
              run: async () => {
                await new Promise<void>(resolve => window.setTimeout(resolve, 800))
                throw new DashboardMessageError('developer.uiPlayground.controls.actionToastFailed')
              },
            },
          })}>{label('retryToast')}</Button>
          <Button type="button" size="sm" variant="ghost" aria-pressed={pending} onClick={() => setPending(value => !value)}>{label('showPending')}</Button>
          <Button type="button" size="sm" loading={pending} onClick={() => setPending(true)}><Icon icon={icons.action.save} />{t('common.actions.save')}</Button>
        </div>
      </div>
    </Container>
    <Container className="grid gap-6 p-4 sm:p-6">
      <div className="grid gap-1"><Heading level="h2">{label('display')}</Heading><Text size="small" className="text-ui-fg-subtle">{label('displayDescription')}</Text></div>
      <div className="flex flex-wrap items-center gap-3">
        <Skeleton className="h-8 w-40" /><Skeleton className="h-8 w-24" />
        <code>{label('code')}</code><Shortcut shortcut="Mod+K" /><Shortcut shortcut={["G", "H"]} /><Shortcut shortcut="Mod+/" /><Shortcut commandBarShortcut="Escape" />
        <Button type="button" variant="secondary" size="sm" onClick={() => void navigator.clipboard.writeText('fixture-article-materials').then(
          () => toast.success(label('copy')), () => toast.error(label('error')),
        )}>{label('copy')}</Button>
      </div>
      <pre className="overflow-auto rounded-lg border border-ui-border-base bg-ui-bg-subtle p-3 text-xs"><code>{JSON.stringify({ operation: 'find', collection: 'articles', select: { title: true } }, null, 2)}</code></pre>
    </Container>
  </>
}

export function PlaygroundForms() {
  const { t } = useTranslation('dashboard')
  const [checked, setChecked] = useState(true)
  const [active, setActive] = useState(false)
  const [choice, setChoice] = useState('draft')
  const [search, setSearch] = useState('')
  const form = useAppForm({ defaultValues: { name: '', enabled: true }, validationLogic: revalidateLogic() })
  const name = useField({ form, name: 'name', validators: { onDynamic: z.string().trim().min(3) } })
  const enabled = useField({ form, name: 'enabled' })
  const submitted = useStore(form.store, state => state.isSubmitSuccessful)
  const label = (key: string) => t(`developer.uiPlayground.controls.${key}`)
  const localeOptions = [{ value: 'en', label: label('localeEnglish') }, { value: 'pl', label: label('localePolish') }]
  const [locale, setLocale] = useState(localeOptions[0]!)
  const error = !name.state.meta.isValid ? label('validation') : undefined
  return <>
    <Container className="grid gap-6 p-4 sm:p-6">
      <div className="grid gap-1"><Heading level="h2">{label('inputs')}</Heading><Text size="small" className="text-ui-fg-subtle">{label('inputsDescription')}</Text></div>
      <div className="grid max-w-3xl gap-4 sm:grid-cols-2">
        <Field><FieldLabel htmlFor="playground-search">{label('search')}</FieldLabel><SearchInput id="playground-search" value={search} onChange={event => setSearch(event.target.value)} /></Field>
        <Field><FieldLabel htmlFor="playground-disabled">{label('disabled')}</FieldLabel><Input id="playground-disabled" disabled value={label('disabledValue')} /></Field>
        <Field className="sm:col-span-2"><FieldLabel htmlFor="playground-textarea">{label('description')}</FieldLabel><Textarea id="playground-textarea" rows={3} placeholder={label('descriptionPlaceholder')} /></Field>
        <div className="flex items-center gap-3"><Checkbox id="playground-checkbox" checked={checked} onCheckedChange={state => setChecked(state === true)} /><Label htmlFor="playground-checkbox">{label('checkbox')} · {checked ? label('on') : label('off')}</Label></div>
        <div className="flex items-center gap-3"><Switch id="playground-switch" checked={active} onCheckedChange={setActive} /><Label htmlFor="playground-switch">{label('switch')} · {active ? label('on') : label('off')}</Label></div>
      </div>
      <Separator />
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-2"><Label id="playground-radio-label">{label('radio')}</Label><RadioGroup aria-labelledby="playground-radio-label" value={choice} onValueChange={setChoice}>
          <div className="flex items-center gap-2"><RadioGroup.Item id="playground-radio-draft" value="draft" /><Label htmlFor="playground-radio-draft">{label('draft')}</Label></div><div className="flex items-center gap-2"><RadioGroup.Item id="playground-radio-published" value="published" /><Label htmlFor="playground-radio-published">{label('published')}</Label></div>
        </RadioGroup></div>
        <div className="grid gap-2"><Label htmlFor="playground-select">{label('select')}</Label><Select value={choice} onValueChange={setChoice}>
          <Select.Trigger id="playground-select"><Select.Value /></Select.Trigger><Select.Content>
            <Select.Item value="draft">{label('draft')}</Select.Item><Select.Item value="published">{label('published')}</Select.Item>
          </Select.Content></Select></div>
      </div>
      <div className="grid max-w-3xl gap-2">
        <Field>
        <FieldLabel>{label('combobox')}</FieldLabel>
        <Combobox.Root items={localeOptions} value={locale} itemToStringLabel={option => option.label} itemToStringValue={option => option.value} isItemEqualToValue={(option, value) => option.value === value.value} onValueChange={option => { if (option) setLocale(option) }}>
          <Combobox.Trigger>{locale.label}</Combobox.Trigger>
          <Combobox.Content><Combobox.Input aria-label={label('combobox')} /><Combobox.List>
            <Combobox.Empty>{label('noOptions')}</Combobox.Empty>
            <Combobox.Collection>{option => <Combobox.Item key={option.value} value={option}>{option.label}</Combobox.Item>}</Combobox.Collection>
          </Combobox.List></Combobox.Content>
        </Combobox.Root>
        </Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-2"><Label htmlFor="playground-date">{label('date')}</Label><Input id="playground-date" type="date" /></div>
        <div className="grid gap-2"><Label htmlFor="playground-price">{label('currency')}</Label><CurrencyInput id="playground-price" code="USD" defaultValue={19.95} /></div>
      </div>
    </Container>
    <Container className="grid gap-5 p-4 sm:p-6">
      <div className="grid gap-1"><Heading level="h2">{label('form')}</Heading><Text size="small" className="text-ui-fg-subtle">{label('formDescription')}</Text></div>
      <form className="grid max-w-xl gap-4" onSubmit={event => { event.preventDefault(); void form.handleSubmit() }}>
        <div className="grid gap-1"><Label htmlFor="playground-form-name">{label('name')}</Label>
          <Input id="playground-form-name" value={name.state.value} onBlur={name.handleBlur} onChange={event => name.handleChange(event.target.value)} aria-invalid={Boolean(error)} aria-describedby={error ? 'playground-form-error' : undefined} />
          {error && <Text id="playground-form-error" size="small" className="text-ui-fg-error" role="alert">{error}</Text>}
        </div>
        <div className="flex items-center gap-3"><Switch id="playground-form-enabled" checked={enabled.state.value} onCheckedChange={enabled.handleChange} /><Label htmlFor="playground-form-enabled">{label('enabled')}</Label></div>
        <div className="flex flex-wrap gap-2"><Button type="submit">{label('validate')}</Button><Button type="button" variant="secondary" onClick={() => { form.reset() }}>{label('reset')}</Button></div>
        {submitted && !error && <Alert variant="success">{label('valid')}</Alert>}
      </form>
    </Container>
  </>
}
