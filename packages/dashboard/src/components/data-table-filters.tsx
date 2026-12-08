import { Fragment, useRef, useState } from 'react'
import type { ReactNode, Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { filterConditionLimit, filterOperandKind, isFilterOperator, parseFilterExpression } from '@aonida/backend/dashboard-contract'
import type { FilterCondition, FilterExpression, FilterOperator } from '@aonida/backend/dashboard-contract'
import { equalContent } from '@aonida/backend/browser'
import { icons } from './icons.js'
import { Button } from './ui/button.js'
import { Drawer } from './ui/drawer.js'
import { DropdownMenu } from './ui/dropdown-menu.js'
import { Input } from './ui/input.js'
import { Select } from './ui/select.js'
import { Tooltip } from './ui/tooltip.js'

export type DataTableFilteringState = Record<string, unknown>
type FilterOption = { value: string; label: string; disabled?: boolean }
type FilterValue = string | string[]
export type DataTableFilter = {
  id: string
  label: string
  operator?: FilterOperator
  operators?: readonly FilterOperator[]
  validateCondition?(condition: FilterCondition): boolean
  appliedOnly?: boolean
  validate?(value: unknown): boolean
} & (
  | { type: 'radio' | 'select' | 'multiselect'; options: FilterOption[] }
  | { type: 'number'; placeholder?: string; min?: number; max?: number; step?: number }
  | { type: 'string' | 'date' | 'datetime'; placeholder?: string }
  | { type: 'relationship'; renderValue(props: { label: string; value: FilterValue; multiple: boolean; onChange(value: FilterValue): void }): ReactNode }
)

type Condition = { key: number; field: string; operator: string; value: FilterValue; join?: 'or' | undefined }
const missing = { field: '', operator: '', value: '' } as const

function operators(field: DataTableFilter | undefined): readonly FilterOperator[] {
  if (!field) return []
  if (field.operators) return field.operators
  return [field.operator ?? (field.type === 'string' ? 'contains' : field.type === 'multiselect' ? 'in' : 'eq')]
}

function readCondition(key: number, field: DataTableFilter, value: unknown): Condition {
  return { key, field: field.id, operator: operators(field)[0] ?? '', value: Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : typeof value === 'string' || typeof value === 'number' ? String(value) : '' }
}

function conditionValue(field: DataTableFilter | undefined, condition: Condition): unknown {
  if (!field || !operators(field).some(operator => operator === condition.operator)) return
  const { value } = condition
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
      parsed = amount
    } else {
      parsed = value
    }
  }
  if (!field.validate || field.validate(parsed)) return parsed
}

function ConditionSelect({ label, value, options, disabled, focusOnMount, connector, onChange }: {
  label: string; value: string; options: readonly FilterOption[]; disabled?: boolean; focusOnMount?: boolean; connector?: boolean; onChange(value: string): void
}) {
  return <Select value={value || null} disabled={disabled ?? false} items={Object.fromEntries(options.map(option => [option.value, option.label]))} onValueChange={onChange}>
    <Select.Trigger autoFocus={focusOnMount ?? false} aria-label={label} size={connector ? "sm" : "default"}
      className={connector ? "w-fit text-xs font-medium data-[size=sm]:h-6" : "w-full min-w-0"}><Select.Value placeholder={label} /></Select.Trigger>
    <Select.Content>
      {options.map(option => <Select.Item key={option.value} value={option.value} disabled={option.disabled ?? false}>{option.label}</Select.Item>)}
    </Select.Content>
  </Select>
}

function ValueEditor({ label, field, value, disabled, multiple, onChange }: {
  label: string; field: DataTableFilter | undefined; value: FilterValue; disabled: boolean; multiple?: boolean; onChange(value: FilterValue): void
}) {
  const text = typeof value === 'string' ? value : ''
  if (field?.type === 'relationship' && !disabled) return field.renderValue({ label, value, multiple: multiple ?? false, onChange })
  if (field && 'options' in field && (field.type === 'multiselect' || multiple)) {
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
  if (field?.type === 'datetime') {
    const date = new Date(text)
    const local = Number.isFinite(date.getTime()) ? new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, -1) : ''
    return <Input aria-label={label} type="datetime-local" disabled={disabled} step="0.001" value={local} onChange={event => {
      const date = new Date(event.currentTarget.value)
      onChange(Number.isFinite(date.getTime()) ? date.toISOString() : '')
    }} />
  }
  const numeric = field?.type === 'number' ? field : undefined
  return <Input aria-label={label} type={numeric ? 'number' : field?.type === 'date' ? 'date' : 'text'} disabled={disabled}
    placeholder={field && 'placeholder' in field ? field.placeholder ?? label : label}
    min={numeric?.min} max={field?.type === 'date' ? '9999-12-31' : numeric?.max} step={numeric ? numeric.step ?? 'any' : undefined}
    value={text} onChange={event => onChange(event.currentTarget.value)} />
}

export function DataTableFilters({ fields, applied, expression, onApply, validate, triggerRef }: {
  fields: readonly DataTableFilter[]
  applied: DataTableFilteringState
  expression?: FilterExpression | undefined
  onApply(next: DataTableFilteringState, expression: FilterExpression): void
  validate?(next: DataTableFilteringState): string | undefined
  triggerRef?: Ref<HTMLButtonElement> | undefined
}) {
  const { t } = useTranslation('dashboard')
  const [open, setOpen] = useState(false)
  const [conditions, setConditions] = useState<Condition[]>([])
  const nextKey = useRef(0)
  const fieldsById = new Map(fields.map(field => [field.id, field]))
  const supportsExpression = (id: string) => Boolean(fieldsById.get(id)?.operators)
  const appliedConditions: Condition[] = fields.flatMap((field, index) => {
    if (field.operators || !Object.hasOwn(applied, field.id)) return []
    const value = applied[field.id]
    return value == null || value === '' || Array.isArray(value) && !value.length ? [] : [readCondition(index, field, value)]
  })
  for (const [index, condition] of (expression ?? []).entries()) {
    appliedConditions.push({ ...condition, key: fields.length + index,
      value: typeof condition.value === 'string' ? condition.value : condition.value ? [...condition.value] : '' })
  }
  const parse = (condition: Condition, previous?: Condition) => {
    const field = fieldsById.get(condition.field)
    if (!field?.operators) return { value: conditionValue(field, condition) }
    const { operator, value } = condition
    if (!isFilterOperator(operator) || !field.operators.includes(operator)) return {}
    const next: FilterCondition = { field: condition.field, operator,
      ...(filterOperandKind(operator) === 'none' ? {} : { value }),
      ...(condition.join === 'or' && previous && supportsExpression(previous.field) ? { join: 'or' } : {}) }
    if (!parseFilterExpression([{ ...next, join: undefined }]) || field.validateCondition && !field.validateCondition(next)) return {}
    return { condition: next }
  }
  const ordered = [...conditions.filter(condition => condition.field && !supportsExpression(condition.field)),
    ...conditions.filter(condition => !condition.field || supportsExpression(condition.field))]
  const parsed = ordered.map((condition, index) => parse(condition, ordered[index - 1]))
  const count = appliedConditions.filter((condition, index) => {
    const result = parse(condition, appliedConditions[index - 1])
    return result.condition !== undefined || result.value !== undefined
  }).length
  const pending = Object.fromEntries(parsed.flatMap((result, index) => result.value === undefined ? [] : [[ordered[index]!.field, result.value]]))
  const nextExpression = parsed.flatMap(entry => entry.condition ? [entry.condition] : [])
  const incomplete = Object.keys(pending).length + nextExpression.length !== conditions.length
  const error = !incomplete && (!parseFilterExpression(nextExpression)
    ? t('collections.filterBuilder.expressionTooLong') : validate?.(pending))
  const usedFields = new Set(conditions.map(condition => condition.field))
  const canAdd = conditions.length < filterConditionLimit && !usedFields.has('') &&
    fields.some(field => !field.appliedOnly && (field.operators || !usedFields.has(field.id)))
  function update(key: number, patch: Partial<Condition>) {
    setConditions(current => current.map(condition => condition.key === key ? { ...condition, ...patch } : condition))
  }

  return <Drawer open={open} onOpenChange={next => {
    if (next) {
      nextKey.current = fields.length + (expression?.length ?? 0)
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
        {ordered.map((condition, index) => {
          const field = fieldsById.get(condition.field)
          const operatorOptions = operators(field)
          const operatorSelected = operatorOptions.some(operator => operator === condition.operator)
          const operandKind = filterOperandKind(condition.operator)
          const advanced = Boolean(field?.operators)
          const parsedCondition = parsed[index]
          const invalidValue = field && operatorSelected && condition.value.length > 0 &&
            parsedCondition?.value === undefined && parsedCondition?.condition === undefined
          const connectorEnabled = advanced && Boolean(ordered[index - 1] && supportsExpression(ordered[index - 1]!.field))
          const fieldOptions = fields.filter(option => option.id === condition.field || !option.appliedOnly && (option.operators || !usedFields.has(option.id)))
            .map(option => ({ value: option.id, label: option.label }))
          const range = typeof condition.value === 'string' ? ['', ''] : condition.value
          return <Fragment key={condition.key}>
            {index > 0 && <div className="flex flex-col items-center">
              <div aria-hidden className="h-2 border-s border-dotted border-border" />
              <ConditionSelect connector label={t('collections.filterBuilder.connector')} disabled={!connectorEnabled}
                options={[{ value: 'and', label: t('collections.filterBuilder.and') }, { value: 'or', label: t('collections.filterBuilder.or') }]}
                value={connectorEnabled && condition.join === 'or' ? 'or' : 'and'}
                onChange={value => update(condition.key, { join: value === 'or' ? 'or' : undefined })} />
              <div aria-hidden className="h-2 border-s border-dotted border-border" />
            </div>}
            <div className="flex items-center gap-2 rounded-lg border border-border bg-muted p-2">
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <ConditionSelect label={t('collections.filterBuilder.field')} options={fieldOptions} value={condition.field} focusOnMount={!condition.field}
                  onChange={id => {
                    const nextOperators = operators(fieldsById.get(id))
                    update(condition.key, { field: id, operator: nextOperators.length === 1 ? nextOperators[0]! : '', value: '', join: supportsExpression(id) ? condition.join : undefined })
                  }} />
                <div className="grid grid-cols-[2rem_minmax(0,1fr)] items-center">
                  <icons.control.conditionOperator aria-hidden="true" stroke={1.5} className="size-4 justify-self-center text-muted-foreground" />
                  <ConditionSelect label={t('collections.filterBuilder.operator')} value={condition.operator} disabled={!field}
                    options={operatorOptions.map(operator => ({ value: operator, label: t(`collections.filterBuilder.operators.${operator}`) }))}
                    onChange={operator => update(condition.key, {
                      operator, value: filterOperandKind(operator) === operandKind ? condition.value : '',
                    })} />
                </div>
                {advanced && operandKind === 'range' ? <>
                  {(['from', 'to'] as const).map((bound, position) => <ValueEditor key={bound} label={t(`collections.filterBuilder.${bound}`)}
                    field={field} disabled={false} value={range[position] ?? ''} onChange={value => {
                      if (typeof value !== 'string') return
                      update(condition.key, { value: position === 0 ? [value, range[1] ?? ''] : [range[0] ?? '', value] })
                    }} />)}
                </> : (!advanced || operandKind !== 'none') && <ValueEditor key={condition.field} label={t('collections.filterBuilder.value')}
                  field={field} disabled={!operatorSelected} value={condition.value} multiple={operandKind === 'list'}
                  onChange={value => update(condition.key, { value })} />}
                {invalidValue && <p className="text-[13px] leading-5 text-destructive" role="status">{t('collections.filters.invalidValue', { field: field.label })}</p>}
              </div>
              <Button type="button" size="icon-sm" variant="ghost" className="text-muted-foreground"
                aria-label={t('collections.filterBuilder.remove', { number: index + 1 })}
                onClick={() => setConditions(current => current.filter(item => item.key !== condition.key))}><icons.control.close aria-hidden="true" /></Button>
            </div>
          </Fragment>
        })}
        {nextExpression.some(condition => condition.join === 'or') && <p className="mt-3 text-xs text-muted-foreground">
          {t('collections.filterBuilder.grouping')}
        </p>}
        {error && <p role="alert" className="mt-3 text-[13px] leading-5 text-destructive">{error}</p>}
        <div className={conditions.length ? 'mt-3 flex flex-wrap items-center gap-2' : 'flex flex-wrap items-center gap-2'}>
          <Button type="button" variant="secondary" disabled={!canAdd}
            onClick={() => {
              const key = nextKey.current++
              setConditions(current => [...current, { key, ...missing }])
            }}><icons.action.create aria-hidden />{t('collections.filterBuilder.add')}</Button>
          <Button type="button" variant="ghost" className="text-muted-foreground" disabled={!conditions.length}
            onClick={() => setConditions([])}><icons.action.remove aria-hidden />{t('collections.filterBuilder.clear')}</Button>
        </div>
      </Drawer.Body>
      <Drawer.Footer>
        <Drawer.Close render={<Button type="button" variant="secondary" />}>{t('common.actions.cancel')}</Drawer.Close>
        <Button type="button" disabled={incomplete || Boolean(error)} onClick={() => {
          if (!equalContent(applied, pending) || !equalContent(expression ?? [], nextExpression)) onApply(pending, nextExpression)
          setOpen(false)
        }}><icons.control.selected aria-hidden />{t('collections.filterBuilder.apply')}</Button>
      </Drawer.Footer>
    </Drawer.Content>
  </Drawer>
}
