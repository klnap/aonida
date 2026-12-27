import { Field as BaseField } from '@base-ui/react/field'
import type { ComponentProps } from 'react'
import { Toolbar } from '../components/toolbar.js'
import { Field as Group, FieldLabel, FieldDescription, FieldError } from '../components/ui/field.js'
import { Input } from '../components/ui/input.js'

type Props = ComponentProps<typeof Group> & { name?: string; disabled?: boolean; invalid?: boolean }

function Root({ orientation, ...props }: Props) {
  return <BaseField.Root {...props} render={<Group orientation={orientation} />} />
}

function Label({ optional, ...props }: ComponentProps<typeof FieldLabel>) {
  return <BaseField.Label {...props} render={<FieldLabel optional={optional} />} />
}

function Description(props: ComponentProps<typeof FieldDescription>) {
  return <BaseField.Description {...props} render={<FieldDescription />} />
}

function ErrorMessage({ errors, reserveSpace, children, ...props }: ComponentProps<typeof FieldError>) {
  return <BaseField.Error {...props} match={children != null || Boolean(errors?.length)}
    render={<FieldError {...(errors && { errors })} reserveSpace={reserveSpace ?? false} />}>
    {children}
  </BaseField.Error>
}

export const Field = Object.assign(Root, { Label, Description, Control: Input, Error: ErrorMessage, Actions: Toolbar })
