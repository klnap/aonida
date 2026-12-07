import { IconEye, IconEyeOff, IconLoader2 } from '@tabler/icons-react'
import { useId, useState } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '../components/ui/button.js'
import { Input } from '../components/ui/input.js'
import { Label } from '../components/ui/label.js'
import { useDashboardBranding } from './branding.js'

export function AuthLayout({ title, description, children, footer }: {
  title: string
  description?: string | undefined
  children: ReactNode
  footer?: ReactNode
}) {
  const heading = useId()
  const branding = useDashboardBranding()
  return <main className="rhea grid min-h-dvh bg-background px-6 py-10 text-foreground sm:place-items-center"
    aria-labelledby={heading}>
    <div className="mx-auto grid w-full max-w-[400px] gap-7">
      <header className="grid gap-3">
        <div className="mb-1 flex min-h-7 items-center text-foreground" role="img" aria-label={branding.name}>{branding.logo}</div>
        <h1 id={heading} className="text-3xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="text-sm leading-6 text-muted-foreground">{description}</p>}
      </header>
      {children}
      {footer}
    </div>
  </main>
}

export function AuthSubmit({ busy, disabled, children, ...props }: ComponentProps<typeof Button> & { busy: boolean }) {
  return <Button {...props} type="submit" size="lg" className="w-full" disabled={busy || disabled} aria-busy={busy}>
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
  return <div className="grid gap-1.5">
    <Label htmlFor={id}>{label}</Label>
    <div className="relative">
      <Input id={id} type={visible ? 'text' : 'password'} required value={value} disabled={disabled}
        autoComplete={autoComplete} minLength={minLength} maxLength={128} spellCheck={false} autoCapitalize="off"
        className="pe-10" onChange={event => onChange(event.target.value)} aria-describedby={help ? `${id}-help` : undefined} />
      <Button type="button" size="icon-xs" variant="ghost" className="absolute end-1 top-1/2 -translate-y-1/2"
        aria-label={visible ? t('auth.hidePassword') : t('auth.showPassword')} aria-pressed={visible} disabled={disabled}
        onClick={() => setVisible(current => !current)}><Icon aria-hidden="true" /></Button>
    </div>
    {help && <p id={`${id}-help`} className="text-xs text-muted-foreground">{help}</p>}
  </div>
}
