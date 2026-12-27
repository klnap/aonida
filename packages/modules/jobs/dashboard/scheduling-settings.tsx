import { InjectionZone } from 'aonida/dashboard/extensions/injection-zone.js'
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Button, Input, Alert, AlertDescription, AlertTitle } from 'aonida/ui'
import { bootstrapKey, useDashboardClient } from 'aonida/dashboard/api/dashboard-queries.js'
import { Page, Section } from 'aonida/dashboard/layouts/page.js'

const settingsKey = ['dashboard', 'scheduling-settings'] as const

export function SchedulingSettings() {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const cache = useQueryClient()
  const query = useQuery({ queryKey: settingsKey, queryFn: ({ signal }) => client.getSchedulingSettings(signal) })
  const [value, setValue] = useState<string>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const current = value ?? query.data?.defaultTimeZone ?? ''
  const zones = typeof Intl.supportedValuesOf === 'function' ? ['UTC', ...Intl.supportedValuesOf('timeZone')] : ['UTC']
  function label(zone: string) {
    const offset = new Intl.DateTimeFormat(undefined, { timeZone: zone, timeZoneName: 'shortOffset' }).formatToParts(new Date()).find(part => part.type === 'timeZoneName')?.value ?? 'GMT'
    const city = zone.split('/').at(-1)?.replaceAll('_', ' ') ?? zone
    return `${city} (${zone}) · ${offset}`
  }
  async function save() {
    setSaving(true); setError(undefined)
    try { await client.updateSchedulingSettings(current); setValue(undefined); await Promise.all([cache.invalidateQueries({ queryKey: settingsKey }), cache.invalidateQueries({ queryKey: bootstrapKey })]) }
    catch { setError(t('settings.scheduling.saveFailed')) }
    finally { setSaving(false) }
  }
  return <Page><InjectionZone name="settings.before" context={{ view: 'scheduling' }} /><Page.Header><div className="min-w-0"><Page.Title>{t('settings.scheduling.title')}</Page.Title><Page.Description>{t('settings.scheduling.description')}</Page.Description></div></Page.Header><Page.Main>
    {error && <Alert variant="destructive"><AlertTitle>{t('settings.scheduling.saveFailed')}</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
    <Section><Section.Header><div><h2 className="font-medium text-ui-fg-base">{t('settings.scheduling.timeZone')}</h2><p className="mt-1 text-sm text-ui-fg-subtle">{t('settings.scheduling.timeZoneHelp')}</p></div></Section.Header><Section.Body>
      {query.isLoading ? <p role="status">{t('common.status.loading')}</p> : query.isError ? <p role="alert">{query.error.message}</p> : <div className="grid max-w-xl gap-3">
        <label className="grid gap-1 text-sm">{t('settings.scheduling.timeZone')}<Input list="scheduling-time-zones" value={current} placeholder={t('settings.scheduling.unset')} onChange={event => setValue(event.target.value)} aria-describedby="scheduling-timezone-help" /></label>
        <datalist id="scheduling-time-zones">{zones.map(zone => <option key={zone} value={zone} label={label(zone)} />)}</datalist>
        <p id="scheduling-timezone-help" className="text-xs text-ui-fg-subtle">{t('settings.scheduling.timeZoneHelp')}</p>
        <Button type="button" className="justify-self-start" disabled={!current || current === (query.data?.defaultTimeZone ?? '') || saving} loading={saving} onClick={() => void save()}>{t('common.actions.save')}</Button>
      </div>}
    </Section.Body></Section>
    <Section><Section.Header><div><h2 className="font-medium text-ui-fg-base">{t('settings.scheduling.missedRuns')}</h2></div></Section.Header><Section.Body><p className="text-sm text-ui-fg-subtle">{t('settings.scheduling.missedRunsHelp')}</p></Section.Body></Section>
  </Page.Main><InjectionZone name="settings.after" context={{ view: 'scheduling' }} /></Page>
}
