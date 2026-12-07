import { message, messageText } from '../../i18n/errors.js'
import { Alert } from '../../components/ui/alert.js'
import { Badge } from '../../components/ui/badge.js'
import { Button } from '../../components/ui/button.js'
import { Input } from '../../components/ui/input.js'
import { Label } from '../../components/ui/label.js'
import { Checkbox } from "../../components/ui/checkbox.js"
import { RadioGroup } from "../../components/ui/radio-group.js"
import { Select } from "../../components/ui/select.js"
import { Container } from '../../components/ui/surface.js'
import { Heading } from '../../components/ui/typography.js'
import { Text } from '../../components/ui/typography.js'
import { Skeleton } from '../../components/ui/skeleton.js'
import { Drawer } from '../../components/ui/drawer.js'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { ContentLocale, ModelLocalePolicy } from '@aonida/backend/browser'
import { defaultLocaleLabel, inferDirection } from '@aonida/backend/browser'
import type { ContentLocaleInput } from '@aonida/backend/browser'
import { DashboardRequestError } from '@aonida/backend/dashboard-contract'
import { bootstrapKey, useDashboardClient } from '../../core/api/dashboard-queries.js'
import { useDashboardPrompt } from '../../components/dashboard-prompt.js'
import { localeIdentityKey, LocalePicker, suggestedLocaleCode } from './locale-picker.js'
import { LocaleLabel } from '../../components/locale-label.js'
import type { DashboardModel } from '@aonida/backend/dashboard-contract'
import { useBootstrap } from '../../core/api/dashboard-queries.js'

const projectLocalizationKey = ['dashboard', 'project-localization'] as const

export function LocalesSettings() {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const confirm = useDashboardPrompt()
  const bootstrap = useBootstrap()
  const query = useQuery({ queryKey: projectLocalizationKey, queryFn: ({ signal }) => client.getProjectLocalization(signal), staleTime: 30_000 })
  const [dialog, setDialog] = useState<'add' | ContentLocale>()
  const [modelDialog, setModelDialog] = useState<DashboardModel>()
  const [modelPolicyStale, setModelPolicyStale] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const [notice, setNotice] = useState<ReturnType<typeof message>>()

  async function refresh() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: projectLocalizationKey }),
      queryClient.invalidateQueries({ queryKey: bootstrapKey }),
      ...['collection', 'document', 'singleton', 'translations', 'global-search', 'search-references', 'content-health', 'integrity']
        .map(scope => queryClient.invalidateQueries({ queryKey: ['dashboard', scope], refetchType: 'none' })),
    ])
  }

  async function mutate(operation: () => Promise<unknown>, success: ReturnType<typeof message>) {
    setBusy(true)
    setError(undefined)
    setNotice(undefined)
    try {
      await operation()
      setNotice(success)
      setDialog(undefined)
      await refresh()
    } catch (reason) {
      if (reason instanceof DashboardRequestError && reason.code === 'CONCURRENCY_CONFLICT') {
        await refresh()
        if (modelDialog) setModelPolicyStale(true)
      }
      setError(reason instanceof DashboardRequestError ? reason : message('settings.locales.saveFailed'))
    } finally {
      setBusy(false)
    }
  }

  async function changeDefault(locale: ContentLocale) {
    if (!await confirm(() => ({
      title: t('settings.locales.defaultTitle'),
      description: t('settings.locales.defaultDescription', { locale: `${locale.label} (${locale.code})` }),
      confirmText: t('settings.locales.setDefault'),
      cancelText: t('settings.locales.cancel'),
    }))) return
    await mutate(() => client.setDefaultLocale(locale.code), message('settings.locales.defaultSuccess', { locale: locale.label }))
  }

  async function deleteLocale(locale: ContentLocale) {
    if (!await confirm(() => ({
      title: t('settings.locales.deleteTitle', { locale: locale.label }),
      description: t('settings.locales.deleteDescription'),
      confirmText: t('settings.locales.delete'),
      cancelText: t('settings.locales.cancel'),
      variant: 'danger',
    }))) return
    await mutate(() => client.deleteRegisteredLocale(locale.code), message('settings.locales.deleteSuccess', { locale: locale.label }))
  }

  const state = query.data
  return <Container className="grid min-w-0 gap-4 p-0">
    <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-4">
      <div className="grid gap-1">
        <Heading level="h1">{t('settings.locales.title')}</Heading>
        <Text size="small" className="text-muted-foreground">{t('settings.locales.description', { project: state?.projectName ?? t('settings.locales.thisProject') })}</Text>
      </div>
      <Button type="button" onClick={() => { setError(undefined); setNotice(undefined); setDialog('add') }} disabled={!state?.initialized}>
        {t('settings.locales.add')}
      </Button>
    </header>
    <div className="grid gap-3 px-4 pb-4">
      {notice && <Text role="status" size="small" className="text-link">{messageText(t, notice)}</Text>}
      {error !== undefined && <Alert variant="destructive"><Text role="alert" size="small">{messageText(t, error)}</Text></Alert>}
      {query.isPending
        ? <div className="grid gap-2">{[0, 1].map(item => <Skeleton className="h-16 w-full" key={item} />)}</div>
        : query.isError
          ? <Alert variant="destructive"><div className="flex flex-wrap items-center justify-between gap-2">
            <Text role="alert" size="small">{messageText(t, query.error instanceof DashboardRequestError ? query.error : message('settings.locales.loadFailed'))}</Text>
            <Button size="sm" variant="secondary" onClick={() => void query.refetch()}>{t('common.actions.retry')}</Button>
          </div></Alert>
          : !state?.initialized
            ? <Alert variant="destructive"><Text size="small">{t('settings.locales.initializeRequired')}</Text></Alert>
            : <ul className="divide-y divide-border rounded-md border border-border">
              {state.locales.map(locale => <li key={locale.code} className="flex flex-wrap items-center justify-between gap-3 p-3">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="grid size-9 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground" aria-hidden="true">{locale.direction === 'rtl' ? '↤' : '↦'}</span>
                  <div className="grid min-w-0 gap-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <strong className="wrap-anywhere"><LocaleLabel locale={locale.code} metadata={{ [locale.code]: locale }} /></strong>
                      {locale.code === state.defaultLocale && <Badge color="blue">{t('settings.locales.default')}</Badge>}
                    </div>
                    <Text size="small" className="text-muted-foreground">{locale.code} · {locale.direction.toUpperCase()}{locale.flag ? ` · ${locale.flag}` : ''}</Text>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1">
                  <Button size="sm" variant="secondary" disabled={busy} onClick={() => { setError(undefined); setNotice(undefined); setDialog(locale) }}>{t('settings.locales.edit')}</Button>
                  {locale.code !== state.defaultLocale && <Button size="sm" variant="secondary" disabled={busy} onClick={() => void changeDefault(locale)}>{t('settings.locales.setDefault')}</Button>}
                  {locale.code !== state.defaultLocale && state.locales.length > 1 && <Button size="sm" variant="ghost" className="text-destructive" disabled={busy} onClick={() => void deleteLocale(locale)}>{t('settings.locales.delete')}</Button>}
                </div>
              </li>)}
            </ul>}
      <Text size="xsmall" className="text-muted-foreground">{t('settings.locales.contentHelp')}</Text>
      <section className="grid gap-3 border-t border-border pt-4" aria-labelledby="model-locales-heading">
        <div className="grid gap-1"><Heading level="h2" id="model-locales-heading">{t('settings.modelLocales.title')}</Heading>
          <Text size="small" className="text-muted-foreground">{t('settings.modelLocales.description')}</Text></div>
        {bootstrap.isPending ? <div className="grid gap-2">{[0, 1].map(item => <Skeleton className="h-16 w-full" key={item} />)}</div>
          : bootstrap.isError ? <Alert variant="destructive"><Text role="alert" size="small">{t('settings.modelLocales.loadFailed')}</Text></Alert>
            : <ul className="divide-y divide-border rounded-md border border-border">
              {(bootstrap.data?.models ?? []).filter(model => model.localization !== 'none').map(model => {
                const policy = model.localePolicy ?? { mode: 'all' as const }
                const locales = model.effectiveLocales ?? state?.locales.map(locale => locale.code) ?? []
                return <li key={model.id} className="flex flex-wrap items-center justify-between gap-3 p-3">
                  <div className="grid min-w-0 gap-1"><strong>{model.label}</strong><Text size="xsmall" className="text-muted-foreground">{model.id} · {policy.mode === 'all' ? t('settings.modelLocales.all') : t('settings.modelLocales.selected')} · {locales.map(code => state?.locales.find(locale => locale.code === code)?.label ?? code).join(', ')}</Text></div>
                  <Button size="sm" variant="secondary" disabled={busy || !state?.initialized} onClick={() => { setError(undefined); setModelDialog(model) }}>{t('settings.modelLocales.edit')}</Button>
                </li>
              })}
            </ul>}
      </section>
    </div>
    <Drawer open={dialog !== undefined} onOpenChange={open => { if (!open && !busy) setDialog(undefined) }}>
      <Drawer.Content>
        <Drawer.Header>
          <Drawer.Title>{dialog === 'add' ? t('settings.locales.addTitle') : t('settings.locales.editTitle', { locale: dialog?.label ?? t('settings.locales.title') })}</Drawer.Title>
          <Drawer.Description>{dialog === 'add' ? t('settings.locales.addDescription') : t('settings.locales.editDescription')}</Drawer.Description>
        </Drawer.Header>
        {dialog !== undefined && <LocaleForm
          key={dialog === 'add' ? 'add' : dialog.code}
          existing={state?.locales ?? []}
          {...(dialog === 'add' ? {} : { initial: dialog })}
          isAdd={dialog === 'add'}
          busy={busy}
          onCancel={() => setDialog(undefined)}
          onSave={input => void mutate(
            () => dialog === 'add' ? client.registerLocale(input) : client.updateLocale(input),
            dialog === 'add' ? message('settings.locales.registered') : message('settings.locales.updated'),
          )}
        />}
      </Drawer.Content>
    </Drawer>
    <Drawer open={modelDialog !== undefined} onOpenChange={open => { if (!open && !busy) { setModelDialog(undefined); setModelPolicyStale(false) } }}>
      <Drawer.Content>
        <Drawer.Header><Drawer.Title>{t('settings.modelLocales.editTitle', { model: modelDialog?.label ?? '' })}</Drawer.Title>
          <Drawer.Description>{t('settings.modelLocales.editDescription')}</Drawer.Description></Drawer.Header>
        {modelDialog && <ModelLocalePolicyForm key={modelDialog.id} model={modelDialog} locales={state?.locales ?? []}
          {...(state?.defaultLocale === undefined ? {} : { defaultLocale: state.defaultLocale })} busy={busy} stale={modelPolicyStale}
          onCancel={() => { setModelDialog(undefined); setModelPolicyStale(false) }} onReload={() => { setModelDialog(undefined); setModelPolicyStale(false) }} onSave={policy => void mutate(
            () => policy.mode === 'all'
              ? client.resetModelLocalePolicy(modelDialog.id, modelDialog.localePolicy ?? { mode: 'all' })
              : client.setModelLocalePolicy(modelDialog.id, policy, modelDialog.localePolicy ?? { mode: 'all' }),
            message('settings.modelLocales.saved', { model: modelDialog.label }),
          )} />}
      </Drawer.Content>
    </Drawer>
  </Container>
}

function ModelLocalePolicyForm({ model, locales, defaultLocale, busy, stale, onCancel, onReload, onSave }: {
  model: DashboardModel
  locales: readonly ContentLocale[]
  defaultLocale?: string
  busy: boolean
  stale: boolean
  onCancel(): void
  onReload(): void
  onSave(policy: ModelLocalePolicy): void
}) {
  const { t } = useTranslation('dashboard')
  const initial = model.localePolicy ?? { mode: 'all' as const }
  const [mode, setMode] = useState<'all' | 'selected'>(initial.mode)
  const [selected, setSelected] = useState<string[]>(initial.mode === 'selected' ? [...initial.locales] : [])
  const toggle = (code: string, checked: boolean) => setSelected(current => checked
    ? [...new Set([...current, code])].sort()
    : current.filter(locale => locale !== code))
  const defaultExcluded = mode === 'selected' && defaultLocale !== undefined && !selected.includes(defaultLocale)
  return <form className="grid gap-4 px-6 py-4" onSubmit={event => { event.preventDefault(); onSave(mode === 'all' ? { mode: 'all' } : { mode: 'selected', locales: [...selected].sort() }) }}>
    <RadioGroup aria-label={t('settings.modelLocales.policy')} value={mode} onValueChange={value => { if (value === 'all' || value === 'selected') setMode(value) }}>
      <div className="grid gap-2 rounded-md border border-border p-3"><div className="flex items-center gap-2"><RadioGroup.Item id="model-locales-all" value="all" /><Label htmlFor="model-locales-all">{t('settings.modelLocales.all')}</Label></div>
        <Text size="xsmall" className="ps-6 text-muted-foreground">{t('settings.modelLocales.allHelp')}</Text></div>
      <div className="grid gap-2 rounded-md border border-border p-3"><div className="flex items-center gap-2"><RadioGroup.Item id="model-locales-selected" value="selected" /><Label htmlFor="model-locales-selected">{t('settings.modelLocales.selected')}</Label></div>
        <Text size="xsmall" className="ps-6 text-muted-foreground">{t('settings.modelLocales.selectedHelp')}</Text></div>
    </RadioGroup>
    {mode === 'selected' && <fieldset className="grid gap-2" disabled={busy}>
      <legend className="text-sm font-medium">{t('settings.modelLocales.choose')}</legend>
      {locales.map(locale => <label key={locale.code} className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-muted">
        <Checkbox checked={selected.includes(locale.code)} onCheckedChange={checked => toggle(locale.code, checked === true)} />
        <LocaleLabel locale={locale.code} metadata={{ [locale.code]: locale }} />
      </label>)}
      {!selected.length && <Text role="alert" size="small" className="text-destructive">{t('settings.modelLocales.selectAtLeastOne')}</Text>}
    </fieldset>}
    {defaultExcluded && <Alert variant="warning"><Text size="small">{t('settings.modelLocales.defaultExcluded')}</Text></Alert>}
    {mode === 'selected' && <Alert variant="warning"><Text size="small">{t('settings.modelLocales.restrictionWarning')}</Text></Alert>}
    {stale && <Alert variant="warning"><div className="grid gap-2"><Text role="alert" size="small">{t('settings.modelLocales.stale')}</Text>
      <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={onReload}>{t('settings.modelLocales.reload')}</Button></div></Alert>}
    <Drawer.Footer><Button type="button" variant="secondary" disabled={busy} onClick={onCancel}>{t('settings.locales.cancel')}</Button>
      <Button type="submit" loading={busy} disabled={busy || stale || mode === 'selected' && selected.length === 0}>{t('settings.locales.save')}</Button></Drawer.Footer>
  </form>
}

function LocaleForm({ existing, initial, isAdd, busy, onCancel, onSave }: {
  existing: readonly ContentLocale[]
  initial?: ContentLocale
  isAdd: boolean
  busy: boolean
  onCancel(): void
  onSave(input: ContentLocaleInput): void
}) {
  const { t } = useTranslation('dashboard')
  const [code, setCode] = useState(initial?.code ?? suggestedLocaleCode(existing.map(item => item.code)))
  const [label, setLabel] = useState(initial?.label ?? '')
  const [direction, setDirection] = useState<'ltr' | 'rtl'>(initial?.direction ?? inferDirection('en'))
  const [directionCustomized, setDirectionCustomized] = useState(initial !== undefined)
  const [flag, setFlag] = useState(initial?.flag ?? '')
  const duplicate = isAdd && existing.some(item => localeIdentityKey(item.code) === localeIdentityKey(code))
  const onCodeChange = (next: string) => {
    setCode(next)
    if (!directionCustomized) setDirection(inferDirection(next))
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    onSave({ code, label: label.trim() || defaultLocaleLabel(code), direction, flag: flag.trim() ? flag.trim().toUpperCase() : null })
  }

  return <form className="grid gap-4 px-6 py-4" onSubmit={submit}>
    {isAdd
      ? <LocalePicker code={code} registered={existing.map(item => item.code)} disabled={busy} onChange={onCodeChange} />
      : <div className="grid gap-1"><Label htmlFor="locale-code">{t('settings.locales.immutableCode')}</Label><Input id="locale-code" value={code} readOnly disabled /></div>}
    {duplicate && <Text role="alert" size="small" className="text-destructive">{t('settings.locales.alreadyExists')}</Text>}
    <div className="grid gap-1"><Label htmlFor="locale-label">{t('settings.locales.label')}</Label><Input id="locale-label" value={label} maxLength={120} disabled={busy} onChange={event => setLabel(event.target.value)} placeholder={t('settings.locales.defaultLabelExample')} /></div>
    <div className="grid gap-1"><Label htmlFor="locale-direction">{t('settings.locales.direction')}</Label><Select value={direction} onValueChange={value => { setDirection(value as 'ltr' | 'rtl'); setDirectionCustomized(true) }} disabled={busy}>
      <Select.Trigger id="locale-direction"><Select.Value /></Select.Trigger><Select.Content><Select.Item value="ltr">{t('settings.locales.leftToRight')}</Select.Item><Select.Item value="rtl">{t('settings.locales.rightToLeft')}</Select.Item></Select.Content>
    </Select></div>
    <div className="grid gap-1"><Label htmlFor="locale-flag">{t('settings.locales.flag')}</Label><Input id="locale-flag" value={flag} maxLength={2} disabled={busy} onChange={event => setFlag(event.target.value.toUpperCase())} placeholder={t('settings.locales.flagExample')} /></div>
    <Drawer.Footer>
      <Button type="button" variant="secondary" disabled={busy} onClick={onCancel}>{t('settings.locales.cancel')}</Button>
      <Button type="submit" loading={busy} disabled={busy || duplicate || !code.trim() || Boolean(label && !label.trim())}>{t('settings.locales.save')}</Button>
    </Drawer.Footer>
  </form>
}
