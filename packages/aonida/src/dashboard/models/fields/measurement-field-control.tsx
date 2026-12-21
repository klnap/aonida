import { useId, useMemo, useState } from 'react'
import type { ComponentProps } from 'react'
import { useTranslation } from 'react-i18next'
import { Combobox } from '../../components/ui/combobox.js'
import { Input } from '../../components/ui/input.js'
import { convertWithFactors, type MeasurementUnit as Unit, type Factors } from '../../../contracts/dashboard/unit-conversion.js'

type Props = {
  config: { unit: Unit; units: readonly Unit[]; precision: number; factors: Factors }
  disabled: boolean
  value: unknown
  inputProps: Omit<ComponentProps<typeof Input>, 'value' | 'onChange' | 'onBlur' | 'disabled'>
  inputRef: (element: HTMLInputElement | null) => void
  onBlur: () => void
  onChange: (value: { value: string; unit: Unit } | null) => void
}
type Measurement = { value: string; unit: Unit }
type Selection = { unit: Unit; source: Measurement | null }

function parseValue(value: unknown, units: readonly Unit[]): value is Measurement {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const candidate = value as Record<string, unknown>
  return typeof candidate.value === 'string' && typeof candidate.unit === 'string' &&
    units.includes(candidate.unit as Unit)
}

function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false
  const a = left as Record<string, unknown>
  const b = right as Record<string, unknown>
  return a.value === b.value && a.unit === b.unit
}

export function MeasurementFieldControl({ config, disabled, value, inputProps, inputRef, onBlur, onChange }: Props) {
  const errorId = useId()
  const { t } = useTranslation('dashboard')
  const choices = useMemo(() => config.units.map(unit => ({ unit, label: unit })), [config.units])
  const original = parseValue(value, config.units) ? value : null
  const [selection, setSelection] = useState<Selection>()
  const requested = selection && sameValue(selection.source, original) && config.units.includes(selection.unit)
    ? selection.unit : original?.unit ?? config.unit
  let selected = requested
  let display = original?.value ?? ''
  let invalid = value != null && !original
  if (original && requested !== original.unit) {
    try {
      display = convertWithFactors(original.value, original.unit, requested, config.factors, config.precision)
    } catch {
      selected = original.unit
      invalid = true
    }
  }

  const edit = (raw: string, unit: Unit) => {
    setSelection(raw === '' ? { unit, source: null } : undefined)
    onChange(raw === '' ? null : { value: raw.replace(',', '.'), unit })
  }

  return <div className="grid min-w-0 gap-2 sm:grid-cols-[minmax(7rem,0.3fr)_minmax(0,1fr)]">
    <Combobox.Root items={choices} itemToStringLabel={item => item.label} itemToStringValue={item => item.unit}
      value={choices.find(item => item.unit === selected) ?? null} disabled={disabled}
      onValueChange={item => {
        if (!item) return
        const unit = item.unit
        setSelection({ unit, source: original })
      }}>
      <Combobox.Trigger aria-label={t('editor.fields.measurementUnit')} data-editorial-control>
        <span className="truncate">{choices.find(item => item.unit === selected)?.label ?? selected}</span>
      </Combobox.Trigger>
      <Combobox.Content><Combobox.Input aria-label={t('editor.fields.searchMeasurementUnits')} />
        <Combobox.Empty>{t('editor.fields.noMeasurementUnits')}</Combobox.Empty>
        <Combobox.List><Combobox.Collection>{item => <Combobox.Item key={item.unit} value={item}>{item.label}</Combobox.Item>}</Combobox.Collection></Combobox.List>
      </Combobox.Content>
    </Combobox.Root>
    <div className="min-w-0">
      <Input {...inputProps} ref={inputRef} type="text" inputMode="decimal" disabled={disabled}
        aria-invalid={Boolean(invalid || inputProps['aria-invalid'])}
        aria-describedby={[inputProps['aria-describedby'], invalid && errorId].filter(Boolean).join(' ') || undefined}
        value={display}
        onChange={event => edit(event.target.value, selected)}
        onBlur={onBlur} />
      {invalid && <span id={errorId} className="text-sm text-ui-fg-error">{t('editor.fields.invalidMeasurement')}</span>}
    </div>
  </div>
}
