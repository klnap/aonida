import { IconEye, IconEyeOff, IconLoader2 } from '@tabler/icons-react'
import { useId, useState } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '../components/ui/button.js'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card.js'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '../components/ui/input-group.js'
import { Field, FieldLabel, FieldDescription } from '../components/ui/field.js'
import { useDashboardBranding } from './branding.js'

export function AuthLayout({ title, description, children, footer }: {
  title: string
  description?: string | undefined
  children: ReactNode
  footer?: ReactNode
}) {
  const heading = useId()
  const branding = useDashboardBranding()
  return <main className="flex min-h-svh flex-col items-center justify-center bg-muted p-6 md:p-10" aria-labelledby={heading}>
    <div className="flex w-full max-w-sm flex-col gap-6">
      <Card>
        <CardHeader>
          <div className="flex items-center" role="img" aria-label={branding.name}>{branding.logo}</div>
          <CardTitle id={heading} role="heading" aria-level={1}>{title}</CardTitle>
          {description && <CardDescription>{description}</CardDescription>}
        </CardHeader>
        <CardContent>{children}</CardContent>
      </Card>
      {footer}
    </div>
  </main>
}

export function AuthSubmit({ busy, disabled, children, ...props }: ComponentProps<typeof Button> & { busy: boolean }) {
  return <Button {...props} type="submit" className="w-full" disabled={busy || disabled} aria-busy={busy}>
    {busy && <IconLoader2 aria-hidden="true" className="size-4 motion-safe:animate-spin" />}
    {children}
  </Button>
}

/** Keep the autocomplete token intact when switching the visibility of the value. */
export function PasswordField({ label, value, onChange, autoComplete, disabled, minLength, help }: {
  label: string; value: string; onChange(value: string): void; autoComplete: 'current-password' | 'new-password'; disabled?: boolean; minLength?: number; help?: string
}) {
  const { t } = useTranslation('dashboard')
  const id = useId()
  const [visible, setVisible] = useState(false)
  const Icon = visible ? IconEyeOff : IconEye
  return <Field>
    <FieldLabel htmlFor={id}>{label}</FieldLabel>
    <InputGroup>
      <InputGroupInput id={id} type={visible ? 'text' : 'password'} required value={value} disabled={disabled}
        autoComplete={autoComplete} minLength={minLength} maxLength={128} spellCheck={false} autoCapitalize="off"
        onChange={event => onChange(event.target.value)} aria-describedby={help ? `${id}-help` : undefined} />
      <InputGroupAddon align="inline-end">
        <InputGroupButton size="icon-xs"
          aria-label={visible ? t('auth.hidePassword') : t('auth.showPassword')} aria-pressed={visible} disabled={disabled}
          onClick={() => setVisible(current => !current)}><Icon aria-hidden="true" /></InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
    {help && <FieldDescription id={`${id}-help`}>{help}</FieldDescription>}
  </Field>
}
