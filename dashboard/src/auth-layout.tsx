import { Eye, EyeSlash } from '@medusajs/icons'
import { Heading, IconButton, Input, Label, Text } from '@medusajs/ui'
import { useId, useState } from 'react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

/** One calm, focused layout for sign-in, recovery, reset and first-run setup. Decorative panel is hidden on small screens. */
export function AuthLayout({ title, description, children, footer }: { title: string; description?: string | undefined; children: ReactNode; footer?: ReactNode }) {
  const { t } = useTranslation('dashboard')
  const brand = t('auth.brand')
  return <div className="grid min-h-dvh bg-ui-bg-base lg:grid-cols-2">
    <main className="flex flex-col justify-center px-6 py-10 sm:px-12">
      <div className="mx-auto grid w-full max-w-[400px] gap-8">
        <div className="txt-compact-large-plus text-ui-fg-base" aria-hidden="true">{brand}</div>
        <header className="grid gap-2">
          <Heading level="h1">{title}</Heading>
          {description && <Text className="text-ui-fg-subtle">{description}</Text>}
        </header>
        {children}
        {footer}
      </div>
    </main>
    <aside aria-hidden="true" className="relative hidden overflow-hidden bg-linear-to-br from-ui-bg-subtle to-ui-bg-component lg:block">
      <div className="absolute inset-0 grid place-items-center">
        <span className="select-none text-[12rem] leading-none font-semibold tracking-tight text-ui-fg-disabled opacity-40">{brand}</span>
      </div>
    </aside>
  </div>
}

/** Password input with a visibility toggle. Autofill and password managers get the right autocomplete token. */
export function PasswordField({ label, value, onChange, autoComplete, disabled, minLength, help }: {
  label: string; value: string; onChange(value: string): void; autoComplete: 'current-password' | 'new-password'; disabled?: boolean; minLength?: number; help?: string
}) {
  const { t } = useTranslation('dashboard')
  const id = useId()
  const [visible, setVisible] = useState(false)
  return <div className="grid gap-1.5">
    <Label htmlFor={id}>{label}</Label>
    <div className="relative">
      <Input id={id} type={visible ? 'text' : 'password'} required value={value} disabled={disabled} autoComplete={autoComplete} minLength={minLength} maxLength={128}
        spellCheck={false} autoCapitalize="off" className="pe-10" onChange={event => onChange(event.target.value)} aria-describedby={help ? `${id}-help` : undefined} />
      <IconButton type="button" size="small" variant="transparent" className="absolute end-1 top-1/2 -translate-y-1/2"
        aria-label={visible ? t('auth.hidePassword') : t('auth.showPassword')} aria-pressed={visible} onClick={() => setVisible(current => !current)}>
        {visible ? <EyeSlash aria-hidden="true" /> : <Eye aria-hidden="true" />}
      </IconButton>
    </div>
    {help && <Text id={`${id}-help`} size="xsmall" className="text-ui-fg-subtle">{help}</Text>}
  </div>
}
