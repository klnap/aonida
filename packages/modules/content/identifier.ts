import type { IdentifierField } from 'aonida/models/types'

export type IdentifierOptions = Omit<IdentifierField, 'type' | 'name'> & { readonly name?: string }

export function identifier({ name = 'identifier', label = 'Identifier', ...options }: IdentifierOptions): IdentifierField {
  return { ...options, type: 'identifier', name, label }
}
