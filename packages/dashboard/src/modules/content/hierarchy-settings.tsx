import { Icon } from '../../components/ui/icon.js'
import { icons } from '../../components/icons.js'
import { useEffect, useState } from 'react'
import { FocusModal } from '../../components/ui/focus-modal.js'
import { Button } from '../../components/ui/button.js'
import { Select } from '../../components/ui/select.js'
import { Heading } from '../../components/ui/typography.js'
import { Text } from '../../components/ui/typography.js'
import { dashboardErrorMessage } from '../../i18n/errors.js'
import { useTranslation } from 'react-i18next'
import type { HierarchySnapshot } from '@aonida/backend/dashboard-contract'

export function HierarchySettings({ open, onOpenChange, snapshot, locales, locale, onSave }: {
  open: boolean
  onOpenChange(open: boolean): void
  snapshot: HierarchySnapshot
  locales: readonly string[]
  locale?: string
  onSave(input: { mode: 'global' | 'per-locale'; expectedVersion: number; referenceLocale?: string }): Promise<HierarchySnapshot>
}) {
  const { t } = useTranslation('dashboard')
  const [mode, setMode] = useState(snapshot.mode)
  const [referenceLocale, setReferenceLocale] = useState(locale ?? locales[0] ?? '')
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const localeKey = locales.join('|')
  useEffect(() => {
    if (!open) return
    setMode(snapshot.mode)
    setReferenceLocale(locale ?? locales[0] ?? '')
    setError(undefined)
  }, [open, snapshot.mode, locale, localeKey])
  const save = async () => {
    if (busy || mode === snapshot.mode) { onOpenChange(false); return }
    setBusy(true)
    setError(undefined)
    try {
      await onSave({ mode, expectedVersion: snapshot.version, ...(mode === 'global' ? { referenceLocale } : {}) })
      onOpenChange(false)
    } catch (reason) { setError(dashboardErrorMessage(t, reason)) }
    finally { setBusy(false) }
  }
  return <FocusModal open={open} onOpenChange={onOpenChange}>
    <FocusModal.Content className="w-full sm:max-w-xl">
      <FocusModal.Header><FocusModal.Title asChild><Heading level="h2">{t('hierarchy.settings.title')}</Heading></FocusModal.Title></FocusModal.Header>
      <FocusModal.Body><div className="grid gap-4 p-5">
        <Text size="small">{t('hierarchy.settings.description')}</Text>
        <div className="grid gap-2 sm:grid-cols-2">
          <Button type="button" variant={mode === 'global' ? 'outline' : 'ghost'} aria-pressed={mode === 'global'} onClick={() => setMode('global')}>{t('hierarchy.settings.global')}</Button>
          <Button type="button" variant={mode === 'per-locale' ? 'outline' : 'ghost'} aria-pressed={mode === 'per-locale'} onClick={() => setMode('per-locale')}>{t('hierarchy.settings.perLocale')}</Button>
        </div>
        {mode !== snapshot.mode && <Text size="small" className="text-muted-foreground">{t(mode === 'global' ? 'hierarchy.settings.mergeWarning' : 'hierarchy.settings.splitDescription', { count: locales.length })}</Text>}
        {mode === 'global' && snapshot.mode === 'per-locale' && <Select value={referenceLocale} onValueChange={setReferenceLocale}>
          <Select.Trigger aria-label={t('hierarchy.settings.referenceLocale')}><Select.Value /></Select.Trigger>
          <Select.Content>{locales.map(code => <Select.Item key={code} value={code}>{code}</Select.Item>)}</Select.Content>
        </Select>}
        {error && <Text role="alert" size="small" className="text-destructive">{error}</Text>}
      </div></FocusModal.Body>
      <FocusModal.Footer><Button type="button" variant="secondary" onClick={() => onOpenChange(false)} disabled={busy}>{t('common.actions.cancel')}</Button><Button type="button" onClick={() => void save()} loading={busy}><Icon icon={icons.action.save} />{t('common.actions.saveChanges')}</Button></FocusModal.Footer>
    </FocusModal.Content>
  </FocusModal>
}
