import { IconButton } from "../../components/ui/button.js"
import { Icon } from '../../components/ui/icon.js'
import { useTranslation } from 'react-i18next'
import { useFormContext, useWatch } from 'react-hook-form'
import { useCallback, useRef, useState } from 'react'
import type { ReactNode, KeyboardEvent } from 'react'
import { EditorialGridCell, type EditorialGridCellPosition } from '../../components/editorial-grid.js'
import { Button } from '../../components/ui/button.js'
import { DropdownMenu } from '../../components/ui/dropdown-menu.js'
import { CurrencyInput } from '../../components/ui/currency-input.js'
import { Input } from '../../components/ui/input.js'
import { Textarea } from '../../components/ui/textarea.js'
import { useFieldInformation } from './editorial-components.js'
import { icons } from '../../components/icons.js'
import { useDashboardToast } from '../../components/dashboard-toast.js'
import { message } from '../../i18n/errors.js'
import type { DashboardField } from 'aonida/contracts/dashboard'

const cellInputClass = 'rounded-none bg-transparent p-0 shadow-none'

export function TranslationCell({ position, field, name, label, readOnly, preview, onFocus, onCopySource }: {
  position: EditorialGridCellPosition
  field: DashboardField
  name: string
  label: string
  readOnly: boolean
  preview: ReactNode
  onFocus(): void
  onCopySource?(): void
}) {
  const { t } = useTranslation('dashboard')
  const dashboardToast = useDashboardToast()
  const { getValues, setValue } = useFormContext()
  const value = useWatch({ name })
  const [editing, setEditing] = useState(false)
  const actionsTrigger = useRef<HTMLButtonElement>(null)
  const information = useFieldInformation(label, field.description, actionsTrigger)
  const focusEditor = useCallback((element: HTMLInputElement | HTMLTextAreaElement | null) => {
    element?.focus({ preventScroll: true })
  }, [])
  const currency = field.type === 'number' ? field.admin?.currency : undefined
  const complex = ['richText', 'relationship', 'upload', 'array', 'blocks', 'group'].includes(field.type)
  const editingValue = editing && !readOnly
  if (readOnly && editing) setEditing(false)
  const edit = () => {
    if (complex) onFocus()
    else setEditing(true)
  }
  const clear = () => setValue(name, field.type === 'checkbox' ? false : currency ? null : '', { shouldDirty: true, shouldValidate: true })
  const keys = (event: KeyboardEvent<HTMLTableCellElement>) => {
    if (readOnly || event.nativeEvent.isComposing) return
    if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === 'F2')) {
      event.preventDefault()
      edit()
    } else if (editingValue && (event.key === 'Escape' ||
      event.key === 'Enter' && event.target instanceof HTMLInputElement)) {
      event.preventDefault()
      if (event.key === 'Escape') event.stopPropagation()
      event.currentTarget.focus({ preventScroll: true })
      setEditing(false)
    }
  }
  const update = (next: string | number | boolean | null) => setValue(name, next, { shouldDirty: true, shouldValidate: true })
  const paste = () => void navigator.clipboard?.readText().then(text => {
    if (!currency) return update(text)
    const amount = text.trim() === '' ? null : Number(text)
    if (amount === null || Number.isFinite(amount)) update(amount)
    else dashboardToast.error(message('validation.expectedNumber'))
  })
  const display = readOnly || (value != null && value !== '') ? preview : undefined
  return <EditorialGridCell position={position} editing={editingValue} onEdit={readOnly ? undefined : edit} onKeyDown={keys}
    onBlur={event => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) setEditing(false)
    }}>
    <div className="flex min-w-0 items-center gap-2">
      <div className="min-h-5 min-w-0 flex-1">
        {!editingValue ? <span className="whitespace-pre-wrap wrap-anywhere">{display}</span>
          : field.type === 'checkbox' ? <input ref={focusEditor} aria-label={label} type="checkbox"
            checked={Boolean(value)} onChange={event => update(event.target.checked)} />
          : field.type === 'textarea' ? <Textarea ref={focusEditor} aria-label={label} className={`min-h-5 overflow-hidden wrap-anywhere ${cellInputClass}`}
            value={value ?? ''} onChange={event => update(event.target.value)} />
          : currency ? <CurrencyInput ref={focusEditor} aria-label={label} size="small"
            code={currency} min={field.min} max={field.max} defaultValue={typeof value === 'number' ? value : undefined}
            onChange={event => {
              const input = event.currentTarget
              if (!input.validity.badInput) update(input.value ? input.valueAsNumber : null)
            }} />
          : <Input ref={focusEditor} aria-label={label} type={field.type === 'number' ? 'number' : 'text'} className={`h-5 ${cellInputClass}`}
            value={value ?? ''} onChange={event => update(event.target.value)} />}
      </div>
      {(!readOnly || information.item) && <DropdownMenu><DropdownMenu.Trigger asChild><IconButton ref={actionsTrigger} type="button" variant="ghost" size="small"
        className="[@media(hover:hover)]:opacity-0 group-hover/cell:opacity-100 group-focus-within/cell:opacity-100"
        aria-label={t('localization.grid.fieldActions', { field: label })}><Icon icon={icons.control.menu} /></IconButton></DropdownMenu.Trigger><DropdownMenu.Content>
        {information.item}
        {!readOnly && <>
          <DropdownMenu.Item onSelect={onFocus}><Icon icon={icons.control.expand} />{t('editor.fields.focus')}</DropdownMenu.Item>
          {onCopySource&&<DropdownMenu.Item onSelect={onCopySource}><Icon icon={icons.action.copy} />{t('localization.grid.copySource')}</DropdownMenu.Item>}
          <DropdownMenu.Item onSelect={()=>{const text=String(getValues(name)??'');void navigator.clipboard?.writeText(text)}}><Icon icon={icons.action.copy} />{t('editor.fields.copyValue')}</DropdownMenu.Item>
          <DropdownMenu.Item onSelect={paste}><Icon icon={icons.action.paste} />{t('editor.fields.pasteValue')}</DropdownMenu.Item>
          <DropdownMenu.Item className="text-ui-fg-error" onSelect={clear}><Icon icon={icons.action.clear} />{t('localization.grid.clearValue')}</DropdownMenu.Item>
        </>}
      </DropdownMenu.Content></DropdownMenu>}
      {information.dialog}
    </div>
  </EditorialGridCell>
}
