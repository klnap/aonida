import { Fragment, useRef, useState } from 'react'
import type { ReactNode, Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { equalContent } from '@aonida/backend/browser'
import { icons } from './icons.js'
import { Button } from './ui/button.js'
import { Drawer } from './ui/drawer.js'
import { DropdownMenu } from './ui/dropdown-menu.js'
import { Input } from './ui/input.js'
import { Select } from './ui/select.js'
import { Tooltip } from './ui/tooltip.js'

export type DataTableFilteringState = Record<string, unknown>
type Operator = 'eq' | 'contains' | 'in' | 'gt' | 'gte' | 'lt' | 'lte' | 'onOrAfter' | 'onOrBefore'
type FilterOption = { value: string; label: string; disabled?: boolean }
type FilterValue = string | string[]
export type DataTableFilter = {
  id: string
  label: string
  operator?: Operator
  appliedOnly?: boolean
  validate?(value: unknown): boolean
} & (
  | { type: 'radio' | 'select' | 'multiselect'; options: FilterOption[] }
  | { type: 'number'; placeholder?: string; includeOperators?: boolean; min?: number; max?: number; step?: number }
  | { type: 'string' | 'date'; placeholder?: string }
  | { type: 'relationship'; renderValue(props: { label: string; value: string; onChange(value: string): void }): ReactNode }
)

type Condition = { key: number; field: string; operator: string; value: FilterValue }
const numberOperators = ['eq', 'gt', 'gte', 'lt', 'lte'] as const
const missing = { field: '', operator: '', value: '' } as const

function operators(field: DataTableFilter | undefined): readonly Operator[] {
  if (!field) return []
  if (field.type === 'number' && field.includeOperators) return numberOperators
  return [field.operator ?? (field.type === 'string' ? 'contains' : field.type === 'multiselect' ? 'in' : 'eq')]
}

function readCondition(key: number, field: DataTableFilter, value: unknown): Condition {
  const options = operators(field)
  const entry = field.type === 'number' && field.includeOperators && value && typeof value === 'object'
    ? Object.entries(value)[0] : undefined
  const operator = entry?.[0].slice(1) ?? options[0] ?? ''
  const raw = entry ? entry[1] : value
  return { key, field: field.id, operator, value: Array.isArray(raw)
    ? raw.filter((item): item is string => typeof item === 'string')
    : typeof raw === 'string' || typeof raw === 'number' ? String(raw) : '' }
}

function conditionValue(field: DataTableFilter | undefined, condition: Condition): unknown {
  if (!field || !operators(field).some(operator => operator === condition.operator)) return
  const { value, operator } = condition
  let parsed: unknown
  if (field.type === 'multiselect') {
    if (!Array.isArray(value) || !value.length || !value.every(item => field.options.some(option => option.value === item))) return
    parsed = value
  } else {
    if (typeof value !== 'string' || !value.trim()) return
    if ('options' in field && !field.options.some(option => option.value === value)) return
    if (field.type === 'date') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return
      const day = new Date(`${value}T00:00:00Z`)
      if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== value) return
    }
    if (field.type === 'number') {
      const amount = Number(value)
      if (!Number.isFinite(amount)) return
      parsed = field.includeOperators ? { [`$${operator}`]: amount } : amount
    } else {
      parsed = value
    }
  }
  if (!field.validate || field.validate(parsed)) return parsed
}

function ConditionSelect({ label, value, options, disabled, focusOnMount, onChange }: {
  label: string; value: string; options: readonly FilterOption[]; disabled?: boolean; focusOnMount?: boolean; onChange(value: string): void
}) {
  return <Select value={value || null} disabled={disabled ?? false} items={Object.fromEntries(options.map(option => [option.value, option.label]))} onValueChange={onChange}>
    <Select.Trigger autoFocus={focusOnMount ?? false} aria-label={label} className="w-full min-w-0"><Select.Value placeholder={label} /></Select.Trigger>
    <Select.Content alignItemWithTrigger={false}>
      {options.map(option => <Select.Item key={option.value} value={option.value} disabled={option.disabled ?? false}>{option.label}</Select.Item>)}
    </Select.Content>
  </Select>
}

function ValueEditor({ label, field, value, disabled, onChange }: {
  label: string; field: DataTableFilter | undefined; value: FilterValue; disabled: boolean; onChange(value: FilterValue): void
}) {
  const text = typeof value === 'string' ? value : ''
  if (field?.type === 'relationship' && !disabled) return field.renderValue({ label, value: text, onChange })
  if (field?.type === 'multiselect') {
    const selected = Array.isArray(value) ? value : []
    const choice = field.options.filter(option => selected.includes(option.value)).map(option => option.label).join(', ')
    return <DropdownMenu>
      <DropdownMenu.Trigger asChild><Button type="button" variant="outline" aria-label={choice ? `${label}: ${choice}` : label} disabled={disabled}
        className="w-full min-w-0 justify-between gap-1.5 px-2 text-[13px] leading-5 font-normal">
        <span className={choice ? 'truncate' : 'truncate text-field-placeholder'}>{choice || label}</span><icons.control.selector aria-hidden className="text-field-placeholder" />
      </Button></DropdownMenu.Trigger>
      <DropdownMenu.Content align="start" className="max-h-72 overflow-y-auto">
        {field.options.map(option => <DropdownMenu.CheckboxItem key={option.value} disabled={option.disabled ?? false}
          checked={selected.includes(option.value)} onCheckedChange={checked => onChange(checked ? [...selected, option.value] : selected.filter(item => item !== option.value))}>
          {option.label}
        </DropdownMenu.CheckboxItem>)}
      </DropdownMenu.Content>
    </DropdownMenu>
  }
  if (field && 'options' in field) return <ConditionSelect label={label} value={text} options={field.options} disabled={disabled} onChange={onChange} />
  const numeric = field?.type === 'number' ? field : undefined
  return <Input aria-label={label} type={numeric ? 'number' : field?.type === 'date' ? 'date' : 'text'} disabled={disabled}
    placeholder={field && 'placeholder' in field ? field.placeholder ?? label : label}
    min={numeric?.min} max={field?.type === 'date' ? '9999-12-31' : numeric?.max} step={numeric ? numeric.step ?? 'any' : undefined}
    value={text} onChange={event => onChange(event.currentTarget.value)} />
}

export function DataTableFilters({ fields, applied, onApply, validate, triggerRef }: {
  fields: readonly DataTableFilter[]
  applied: DataTableFilteringState
  onApply(next: DataTableFilteringState): void
  validate?(next: DataTableFilteringState): string | undefined
  triggerRef?: Ref<HTMLButtonElement> | undefined
}) {
  const { t } = useTranslation('dashboard')
  const [open, setOpen] = useState(false)
  const [conditions, setConditions] = useState<Condition[]>([])
  const nextKey = useRef(0)
  const fieldsById = new Map(fields.map(field => [field.id, field]))
  const appliedConditions = fields.flatMap((field, index) => {
    if (!Object.hasOwn(applied, field.id)) return []
    const value = applied[field.id]
    return value == null || value === '' || Array.isArray(value) && !value.length ? [] : [readCondition(index, field, value)]
  })
  const count = appliedConditions.filter(condition => conditionValue(fieldsById.get(condition.field), condition) !== undefined).length
  const pending = Object.fromEntries(conditions.flatMap(condition => {
    const value = conditionValue(fieldsById.get(condition.field), condition)
    return value === undefined ? [] : [[condition.field, value]]
  }))
  const incomplete = Object.keys(pending).length !== conditions.length
  const error = !incomplete && validate?.(pending)
  const editableFields = fields.filter(field => !field.appliedOnly)
  const usedFields = new Set(conditions.map(condition => condition.field))
  const canAdd = editableFields.some(field => !usedFields.has(field.id)) && !usedFields.has('')
  function update(key: number, patch: Partial<Condition>) {
    setConditions(current => current.map(condition => condition.key === key ? { ...condition, ...patch } : condition))
  }

  return <Drawer open={open} onOpenChange={next => {
    if (next) {
      nextKey.current = fields.length
      setConditions(appliedConditions)
    }
    setOpen(next)
  }}>
    <Tooltip content={t('collections.filterBuilder.title')}>
      <Drawer.Trigger render={<Button ref={triggerRef} type="button" size="icon-sm" variant="ghost" className="relative"
        aria-label={count ? t('collections.filterBuilder.active', { count }) : t('collections.filterBuilder.title')} />}>
        <icons.action.filter aria-hidden="true" />
        {count > 0 && <span aria-hidden="true" className="pointer-events-none absolute -end-1 -top-1 min-w-3.5 rounded-full bg-information-surface px-0.5 text-center text-[10px] leading-3.5 font-medium text-information tabular-nums">{count}</span>}
      </Drawer.Trigger>
    </Tooltip>
    <Drawer.Content>
      <Drawer.Header><Drawer.Title>{t('collections.filterBuilder.title')}</Drawer.Title></Drawer.Header>
      <Drawer.Body>
        {conditions.map((condition, index) => {
          const field = fieldsById.get(condition.field)
          const operatorOptions = operators(field)
          const operatorSelected = operatorOptions.some(operator => operator === condition.operator)
          const invalidValue = field && operatorSelected && condition.value.length > 0 && !Object.hasOwn(pending, condition.field)
          const fieldOptions = fields.filter(option => option.id === condition.field || !option.appliedOnly && !usedFields.has(option.id))
            .map(option => ({ value: option.id, label: option.label }))
          return <Fragment key={condition.key}>
            {index > 0 && <div className="flex flex-col items-start ps-5 text-muted-foreground">
              <div aria-hidden className="ms-3 h-2 border-s border-dotted border-border" />
              <span className="rounded border border-border bg-muted px-1.5 text-[10px] leading-4 font-medium uppercase">{t('collections.filterBuilder.and')}</span>
              <div aria-hidden className="ms-3 h-2 border-s border-dotted border-border" />
            </div>}
            <div className="grid gap-2 rounded-lg border border-border bg-muted p-2">
              <ConditionSelect label={t('collections.filterBuilder.field')} options={fieldOptions} value={condition.field} focusOnMount={!condition.field}
                onChange={id => {
                  const nextOperators = operators(fieldsById.get(id))
                  update(condition.key, { field: id, operator: nextOperators.length === 1 ? nextOperators[0]! : '', value: '' })
                }} />
              <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2">
                <ConditionSelect label={t('collections.filterBuilder.operator')} value={condition.operator} disabled={!field}
                  options={operatorOptions.map(operator => ({ value: operator, label: t(`collections.filterBuilder.operators.${operator}`) }))}
                  onChange={operator => update(condition.key, { operator })} />
                <ValueEditor key={condition.field} label={t('collections.filterBuilder.value')} field={field} disabled={!operatorSelected} value={condition.value}
                  onChange={value => update(condition.key, { value })} />
                <Button type="button" size="icon-sm" variant="ghost" className="text-muted-foreground"
                  aria-label={t('collections.filterBuilder.remove', { number: index + 1 })}
                  onClick={() => setConditions(current => current.filter(item => item.key !== condition.key))}><icons.control.close aria-hidden="true" /></Button>
              </div>
              {invalidValue && <p className="text-[13px] leading-5 text-destructive" role="status">{t('collections.filters.invalidValue', { field: field.label })}</p>}
            </div>
          </Fragment>
        })}
        {error && <p role="alert" className="mt-3 text-[13px] leading-5 text-destructive">{error}</p>}
        <div className={conditions.length ? 'mt-3 flex flex-wrap items-center gap-2' : 'flex flex-wrap items-center gap-2'}>
          <Button type="button" variant="secondary" disabled={!canAdd}
            onClick={() => {
              const key = nextKey.current++
              setConditions(current => [...current, { key, ...missing }])
            }}>{t('collections.filterBuilder.add')}</Button>
          <Button type="button" variant="ghost" className="text-muted-foreground" disabled={!conditions.length}
            onClick={() => setConditions([])}>{t('collections.filterBuilder.clear')}</Button>
        </div>
      </Drawer.Body>
      <Drawer.Footer>
        <Drawer.Close render={<Button type="button" variant="secondary" />}>{t('common.actions.cancel')}</Drawer.Close>
        <Button type="button" disabled={incomplete || Boolean(error)} onClick={() => {
          if (!equalContent(applied, pending)) onApply(pending)
          setOpen(false)
        }}>{t('collections.filterBuilder.apply')}</Button>
      </Drawer.Footer>
    </Drawer.Content>
  </Drawer>
}
