import { ExtensionPoint } from '../extensions/injection-zone.js'
import { ExtensionScope } from '../extensions/scope.js'
import { Field as BaseField } from '@base-ui/react/field'
import type { ComponentProps } from 'react'
import { Toolbar } from '../components/toolbar.js'
import { Field as Group, FieldLabel, FieldDescription, FieldError } from '../components/ui/field.js'
import { Input } from '../components/ui/input.js'

type Props = ComponentProps<typeof Group> & { name?: string; disabled?: boolean; invalid?: boolean }

function Root({ orientation, ...props }: Props) {
  return <ExtensionScope {...(props.name && { field: props.name })}>
    <ExtensionPoint name="field.root"><BaseField.Root {...props} render={<Group orientation={orientation} />} /></ExtensionPoint>
  </ExtensionScope>
}

function Label({ optional, ...props }: ComponentProps<typeof FieldLabel>) {
  return <ExtensionPoint name="field.label"><BaseField.Label {...props} render={<FieldLabel optional={optional} />} /></ExtensionPoint>
}

function Description(props: ComponentProps<typeof FieldDescription>) {
  return <ExtensionPoint name="field.description"><BaseField.Description {...props} render={<FieldDescription />} /></ExtensionPoint>
}

function ErrorMessage({ errors, reserveSpace, children, ...props }: ComponentProps<typeof FieldError>) {
  return <ExtensionPoint name="field.error"><BaseField.Error {...props} match={children != null || Boolean(errors?.length)}
    render={<FieldError {...(errors && { errors })} reserveSpace={reserveSpace ?? false} />}>
    {children}
  </BaseField.Error></ExtensionPoint>
}

function Control(props: ComponentProps<typeof Input>) {
  return <ExtensionPoint name="field.control"><Input {...props} /></ExtensionPoint>
}

function Actions({ children, ...props }: ComponentProps<typeof Toolbar>) {
  return <Toolbar {...props}><ExtensionPoint name="field.actions">{children}</ExtensionPoint></Toolbar>
}

export const Field = Object.assign(Root, { Label, Description, Control, Error: ErrorMessage, Actions })
