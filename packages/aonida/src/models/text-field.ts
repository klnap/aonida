import type { Field, TextField } from './types.js'

export function isTextField(field: Field): field is TextField {
  return field.type === 'text' || field.type === 'textarea'
}
