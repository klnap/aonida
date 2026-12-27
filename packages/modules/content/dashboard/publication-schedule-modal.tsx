import { useAppForm, useField, useStore } from 'aonida/dashboard/models/form-hooks.js'
import { dashboardActions } from 'aonida/contracts/dashboard'
import { DashboardMessageError, dashboardErrorMessage } from 'aonida/dashboard/i18n/errors.js'
import { useTranslation } from 'react-i18next'
import { useState, useEffect, useMemo } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Button, Input, Select, Heading, FocusModal } from 'aonida/ui'
import type { DashboardPublicationSchedule } from 'aonida/contracts/dashboard'
import { zonedLocalTimeToIso } from 'aonida/dashboard/workspace/time/zoned-time.js'
import { useBootstrap, useDashboardClient } from 'aonida/dashboard/api/dashboard-queries.js'
import { localeName } from 'aonida/dashboard/components/locale-label.js'

export function PublicationScheduleModal({ model, documentId, version, action, window, existing, initialDate, initialZone, availableLocales, publishedLocales, currentLocale, includeSharedDefault, onClose }: {
  model: string; documentId: string; version: number; action: 'publish' | 'unpublish'; window: boolean
  initialDate?: string; initialZone?: string
  existing?: DashboardPublicationSchedule | undefined
  availableLocales: readonly string[]; publishedLocales: readonly string[]; currentLocale?: string | undefined; includeSharedDefault: boolean; onClose(): void
}) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const bootstrap = useBootstrap().data
  const projectTimeZone = bootstrap?.project.defaultSchedulingTimeZone
  const target = bootstrap?.models.find(item => item.id === model)
  const actions = target && dashboardActions(target)
  const choices = existing?.locales ?? (action === 'publish' ? availableLocales : publishedLocales)
  const defaults = useMemo(() => {
    const timeZone = existing?.timeZone ?? initialZone ?? projectTimeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC'
    const when = existing ? zonedDateTimeValue(new Date(existing.startsAt), existing.timeZone)
      : initialDate && initialDate > zonedDateTimeValue(new Date(), timeZone).slice(0, 10)
        ? initialDate + 'T09:00' : zonedDateTimeValue(new Date(Date.now() + 5 * 60_000), timeZone)
    return {
      timeZone, when, windowEnabled: window, includeShared: existing?.includeShared ?? includeSharedDefault,
      selected: [...(existing?.locales ?? (currentLocale && choices.includes(currentLocale) ? [currentLocale] : choices.slice(0, 1)))],
      ends: existing?.endsAt ? zonedDateTimeValue(new Date(existing.endsAt), existing.timeZone) : '',
    }
  }, [existing, initialZone, projectTimeZone, initialDate, window, includeSharedDefault, currentLocale, choices])
  const form = useAppForm({ defaultValues: defaults, onSubmit: ({ value }) => submit(value) })
  const busy = useStore(form.store, state => state.isSubmitting)
  const { state: { value: timeZone }, handleChange: setTimeZone } = useField({ form, name: 'timeZone' })
  const { state: { value: when }, handleChange: setWhen } = useField({ form, name: 'when' })
  const { state: { value: windowEnabled }, handleChange: setWindowEnabled } = useField({ form, name: 'windowEnabled' })
  const { state: { value: includeShared }, handleChange: setIncludeShared } = useField({ form, name: 'includeShared' })
  const { state: { value: selected }, handleChange: setSelected } = useField({ form, name: 'selected' })
  const { state: { value: ends }, handleChange: setEnds } = useField({ form, name: 'ends' })
  useEffect(() => {
    if (!existing && !initialZone && projectTimeZone && !form.getFieldMeta('timeZone')?.isTouched)
      form.setFieldValue('timeZone', projectTimeZone, { dontUpdateMeta: true })
  }, [existing, initialZone, projectTimeZone, form])
  const [error, setError] = useState<string>()
  const timeZones = useMemo((): string[] => {
    const values = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : ['UTC']
    return [...new Set([timeZone, ...values])].sort((a, b) => a.localeCompare(b))
  }, [timeZone])
  async function submit({ timeZone, when, windowEnabled, includeShared, selected, ends }: typeof defaults) {
    if (!actions?.[existing?.status === 'active' ? 'unpublish' : action] || windowEnabled && !actions.unpublish) return
    setError(undefined)
    try {
      if (choices.length && !selected.length) throw new DashboardMessageError('publishing.scheduleChooseLocale')
      const startsAt = zonedLocalTimeToIso(when, timeZone)
      const endsAt = windowEnabled ? zonedLocalTimeToIso(ends, timeZone) : undefined
      if ((!existing || existing.status === 'scheduled') && Date.parse(startsAt) <= Date.now() || endsAt && Date.parse(endsAt) <= Math.max(Date.now(), Date.parse(startsAt))) throw new DashboardMessageError('publishing.scheduleTimesInvalid')
      if (existing) {
        await client.updatePublicationSchedule(existing.id, { expectedVersion: existing.version,
          ...(existing.status === 'scheduled' ? { startsAt } : {}), ...(endsAt ? { endsAt } : existing.endsAt ? { endsAt: null } : {}) })
        await queryClient.invalidateQueries({ queryKey: ['dashboard', 'publication-schedules'] })
        await queryClient.invalidateQueries({ queryKey: ['dashboard', 'editorial-calendar'] })
        onClose()
        return
      }
      const scopes: readonly (string | undefined)[] = choices.length ? selected : [undefined]
      const impactTokens = await Promise.all(scopes.map(async (locale, index) => {
        const impact = await client.previewImpact({ model, id: documentId, operation: action, ...(locale ? { locale } : {}), ...(action === 'publish' ? { includeShared: includeShared && index === 0 } : {}) })
        if (impact.status === 'blocked' || impact.status === 'unavailable') throw new DashboardMessageError('publishing.scheduleImpactBlocked')
        return { ...(locale ? { locale } : {}), token: impact.token }
      }))
      await client.createPublicationSchedule(model, documentId, {
        action, locales: scopes.filter((locale): locale is string => locale !== undefined), startsAt, ...(endsAt ? { endsAt } : {}), timeZone,
        expectedVersion: version, includeShared: action === 'publish' && includeShared, impactTokens,
      })
      await queryClient.invalidateQueries({ queryKey: ['dashboard', 'publication-schedules'] })
      await queryClient.invalidateQueries({ queryKey: ['dashboard', 'editorial-calendar'] })
      onClose()
    } catch (reason) { setError(dashboardErrorMessage(t, reason)) }
  }
  const toggleLocale = (locale: string, checked: boolean) => setSelected(current => checked ? [...new Set([...current, locale])] : current.filter(item => item !== locale))
  return <FocusModal open onOpenChange={open => { if (!open && !busy) onClose() }}>
    <FocusModal.Content>
      <FocusModal.Header><FocusModal.Title asChild><Heading level="h2">{t(existing ? 'publishing.scheduleReschedule' : window ? 'publishing.scheduleWindow' : action === 'publish' ? 'publishing.schedulePublish' : 'publishing.scheduleUnpublish')}</Heading></FocusModal.Title></FocusModal.Header>
      <FocusModal.Body className="min-h-0 px-6 py-4">
        <form id="publication-schedule-form" onSubmit={event => { event.preventDefault(); void form.handleSubmit() }} className="grid gap-5">
          <FocusModal.Description className="text-ui-fg-subtle">{t('publishing.scheduleReviewedVersion', { version: existing?.expectedVersion ?? version })}</FocusModal.Description>
          <p className="text-sm text-ui-fg-subtle">{t('publishing.scheduleTimeNote')}</p>
          <label className="grid gap-2 text-sm">{t('publishing.scheduleTimeZone')}<Select value={timeZone} disabled={Boolean(existing)} onValueChange={value => { if (value) setTimeZone(value) }}>
            <Select.Trigger aria-label={t('publishing.scheduleTimeZone')}><Select.Value /></Select.Trigger><Select.Content>{timeZones.map(zone => <Select.Item key={zone} value={zone}>{zone}</Select.Item>)}</Select.Content>
          </Select></label>
          <label className="grid gap-2 text-sm">{t('publishing.scheduleStartsAt')}<Input type="datetime-local" required disabled={existing?.status === 'active'} value={when} onChange={event => setWhen(event.target.value)} /></label>
          {existing && actions?.unpublish && action === 'publish' && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={windowEnabled} onChange={event => setWindowEnabled(event.target.checked)} />{t('publishing.scheduleWindowEnabled')}</label>}
          {windowEnabled && <label className="grid gap-2 text-sm">{t('publishing.scheduleEndsAt')}<Input type="datetime-local" required value={ends} onChange={event => setEnds(event.target.value)} /></label>}
          {choices.length > 0 && <fieldset className="grid gap-2"><legend className="text-sm font-medium">{t('publishing.scheduleLocales')}</legend>{choices.map(locale => <label key={locale} className="flex items-center gap-2 text-sm">
            <input type="checkbox" disabled={Boolean(existing)} checked={selected.includes(locale)} onChange={event => toggleLocale(locale, event.target.checked)} />{localeName(locale)}
          </label>)}</fieldset>}
          {action === 'publish' && <label className="flex items-start gap-2 text-sm"><input type="checkbox" disabled={Boolean(existing)} checked={includeShared} onChange={event => setIncludeShared(event.target.checked)} />
            <span>{t('publishing.scheduleShared')}</span></label>}
          <p className="text-sm text-ui-fg-subtle">{t('publishing.scheduleLocaleSnapshot')}</p>
          {error && <p role="alert" className="text-sm text-ui-tag-red-text">{error}</p>}
        </form>
      </FocusModal.Body>
      <FocusModal.Footer><FocusModal.Close asChild><Button type="button" variant="secondary" disabled={busy}>{t('common.actions.cancel')}</Button></FocusModal.Close>
        <Button type="submit" form="publication-schedule-form" loading={busy}>{t('publishing.scheduleConfirm')}</Button></FocusModal.Footer>
    </FocusModal.Content>
  </FocusModal>
}

function zonedDateTimeValue(instant: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(instant)
  const part = (name: Intl.DateTimeFormatPartTypes) => parts.find(item => item.type === name)?.value ?? ''
  return `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}`
}
