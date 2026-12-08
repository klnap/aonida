import { useTranslation } from 'react-i18next'
import { useFormContext, useWatch } from 'react-hook-form'
import type { ReactNode, KeyboardEvent } from 'react'
import { Button } from '../../components/ui/button.js'
import { DropdownMenu } from '../../components/ui/dropdown-menu.js'
import { Input } from '../../components/ui/input.js'
import { icons } from '../../components/icons.js'
import type { DashboardField } from '@aonida/backend/dashboard-contract'

export function TranslationCell({ field, name, label, readOnly, preview, onFocus, onCopySource }: {
  field: DashboardField
  name: string
  label: string
  readOnly: boolean
  preview: ReactNode
  onFocus(): void
  onCopySource?(): void
}) {
  const { t } = useTranslation('dashboard')
  const { getValues, setValue } = useFormContext()
  const value = useWatch({ name })
  const complex = ['richText', 'relationship', 'upload', 'array', 'blocks', 'group'].includes(field.type)
  const edit = () => complex ? onFocus() : undefined
  const clear = () => setValue(name, field.type === 'checkbox' ? false : '', { shouldDirty: true, shouldValidate: true })
  const keys = (event: KeyboardEvent<HTMLElement>) => {
    if (readOnly || complex || event.nativeEvent.isComposing) return
    if (event.key === 'Enter' && event.target === event.currentTarget) { event.preventDefault(); (event.currentTarget.querySelector('input') as HTMLInputElement | null)?.focus() }
    if (event.key === 'Escape' && event.target instanceof HTMLInputElement) { event.preventDefault(); event.target.blur() }
  }
  const input = field.type === 'textarea' ? <textarea aria-label={label} className="min-h-10 w-full resize-y rounded-md border border-input bg-field-background px-2 py-1.5 text-sm" disabled={readOnly} value={value ?? ''} onChange={event => setValue(name,event.target.value,{shouldDirty:true,shouldValidate:true})} />
    : <Input aria-label={label} type={field.type==='number'?'number':'text'} disabled={readOnly} value={value ?? ''} onChange={event=>setValue(name,event.target.value,{shouldDirty:true,shouldValidate:true})} />
  return <div tabIndex={0} onKeyDown={keys} className="group min-w-56 rounded-sm focus-visible:outline-2 focus-visible:outline-ring">
    {complex ? <Button variant="ghost" className="w-full justify-start" onClick={edit} disabled={readOnly}>{preview}</Button>
      : <label className="block">{!readOnly && field.type!=='checkbox' && input}{readOnly || field.type==='checkbox' ? preview : null}{field.type==='checkbox'&&!readOnly&&<input aria-label={label} type="checkbox" checked={Boolean(value)} onChange={event=>setValue(name,event.target.checked,{shouldDirty:true,shouldValidate:true})}/>}</label>}
    {!readOnly && <DropdownMenu><DropdownMenu.Trigger asChild><Button variant="ghost" size="icon-sm" aria-label={t('localization.grid.fieldActions', { field: label })}><icons.control.menu /></Button></DropdownMenu.Trigger><DropdownMenu.Content>
      <DropdownMenu.Item onSelect={onFocus}><icons.action.edit />{t('editor.fields.focus')}</DropdownMenu.Item>
      {onCopySource&&<DropdownMenu.Item onSelect={onCopySource}><icons.action.copy />{t('localization.grid.copySource')}</DropdownMenu.Item>}
      <DropdownMenu.Item onSelect={()=>{const text=String(getValues(name)??'');void navigator.clipboard?.writeText(text)}}><icons.action.copy />{t('editor.fields.copyValue')}</DropdownMenu.Item>
      <DropdownMenu.Item onSelect={()=>void navigator.clipboard?.readText().then(text=>setValue(name,text,{shouldDirty:true,shouldValidate:true}))}><icons.action.paste />{t('editor.fields.pasteValue')}</DropdownMenu.Item>
      <DropdownMenu.Item onSelect={clear}><icons.action.delete />{t('localization.grid.clearValue')}</DropdownMenu.Item>
    </DropdownMenu.Content></DropdownMenu>}
  </div>
}
