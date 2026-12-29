import { useEffect, useRef, type AriaAttributes } from 'react'
import { useController, useFormContext, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { Button } from '../../components/ui/button.js'
import { Input } from '../../components/ui/input.js'

function slugify(value: string): string { return value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') }

export function SlugControl({ name, source, disabled, placeholder, inputProps }: {
  name: string
  source: string | undefined
  disabled: boolean
  placeholder: string | undefined
  inputProps: AriaAttributes & { id: string }
}) {
  const { t } = useTranslation('dashboard')
  const { control, getValues, setValue } = useFormContext()
  const { field } = useController({ control, name })
  const sourceName = source ? name.replace(/[^.]+$/, source) : name
  const title = useWatch({ control, name: sourceName, exact: true, disabled: !source })
  // Preserve stored URLs. Only an empty field or an explicit regeneration opts in.
  const automatic = useRef(!field.value)
  const previous = useRef(title)
  const generated = useRef(field.value)
  useEffect(() => {
    const changed = previous.current !== title
    previous.current = title
    if (!changed || !automatic.current || disabled || !source || typeof title !== 'string') return
    const current = getValues(name)
    if (current !== generated.current) {
      automatic.current = false
      return
    }
    const next = slugify(title)
    generated.current = next
    if (current !== next) setValue(name, next, { shouldDirty: true })
  }, [disabled, getValues, name, setValue, source, title])

  function generate() {
    const value = getValues(sourceName)
    if (!source || typeof value !== 'string') return
    automatic.current = true
    generated.current = slugify(value)
    field.onChange(generated.current)
  }
  return <div className="grid min-w-0 items-center gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
    <Input {...inputProps} type="text" placeholder={placeholder} ref={field.ref} onBlur={field.onBlur}
      disabled={disabled} value={typeof field.value === 'string' ? field.value : ''}
      onChange={event => { automatic.current = false; field.onChange(event) }} />
    <Button type="button" size="sm" variant="secondary" disabled={disabled || !source} onClick={generate}>
      {t(field.value ? 'editor.fields.regenerateSlug' : 'editor.fields.generateSlug')}
    </Button>
  </div>
}
