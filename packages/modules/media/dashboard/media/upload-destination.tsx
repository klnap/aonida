import { Select, Text } from 'aonida/ui'
import type { resolveUploadTarget } from './upload-target.js'
import { useTranslation } from 'react-i18next'

export function UploadDestination({ target, busy, onChange }: {
  target: ReturnType<typeof resolveUploadTarget>
  busy: boolean
  onChange: (value: string) => void
}) {
  const { t } = useTranslation('dashboard')
  const { destinations, destination } = target
  if (!destinations || (destinations.length === 1 && destination)) return null
  if (!destinations.length) return <Text size="small">{t('media.unavailableValue')}</Text>
  return <Select size="small" value={destination ?? ''} onValueChange={onChange} disabled={busy}>
    <Select.Trigger aria-label={t('media.destination')}><Select.Value placeholder={t('media.destination')} /></Select.Trigger>
    <Select.Content>{destinations.map(name => <Select.Item key={name} value={name}>{name}</Select.Item>)}</Select.Content>
  </Select>
}
