import { lazy, Suspense, useState, type ReactNode } from 'react'
import { Popover } from './popover.js'
import { Button } from './button.js'

const Editor = lazy(() => import('./color-editor.js'))

export interface ColorPickerProps {
  label: string
  value?: string
  defaultValue?: string
  defaultColor?: string
  defaultOpen?: boolean
  disabled?: boolean
  readOnly?: boolean
  invalid?: boolean
  alpha?: boolean
  presets?: readonly { name: string; color: string }[]
  renderPreview?(color: string): ReactNode
  renderTrigger?(color: string): ReactNode
  onChange?(draft: string): void
  onCommit?(color: string): void
  onCancel?(): void
}

export function ColorPicker(props: ColorPickerProps) {
  const { label, disabled, readOnly, invalid, defaultColor = '#64748b' } = props
  const [local, setLocal] = useState(props.defaultValue ?? defaultColor)
  const value = props.value ?? local
  const [open, setOpen] = useState(!!props.defaultOpen)
  function cancel() {
    setOpen(false)
    props.onCancel?.()
  }
  return (
    <Popover open={open && !disabled && !readOnly} onOpenChange={(next) => (next ? setOpen(true) : cancel())}>
      <Popover.Trigger asChild disabled={!!disabled || !!readOnly}>
        <Button type="button" variant="secondary" aria-label={label} aria-invalid={invalid}>
          {props.renderTrigger?.(value) ?? (
            <>
              {props.renderPreview?.(value) ?? (
                <span
                  className="size-4 rounded border border-ui-border-strong"
                  style={{ backgroundColor: value }}
                />
              )}
              {value}
            </>
          )}
        </Button>
      </Popover.Trigger>
      <Popover.Content
        aria-label={label}
        className="w-72 max-w-[calc(100vw-1rem)] max-h-[var(--available-height)] overflow-y-auto p-4"
      >
        {open && (
          <Suspense fallback={<span role="status">…</span>}>
            <Editor
              key={value}
              {...props}
              value={value}
              defaultColor={defaultColor}
              onCancel={cancel}
              onCommit={(color) => {
                if (props.value === undefined) setLocal(color)
                setOpen(false)
                props.onCommit?.(color)
              }}
            />
          </Suspense>
        )}
      </Popover.Content>
    </Popover>
  )
}
