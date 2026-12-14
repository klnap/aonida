import { sql as kysely } from 'kysely'
import type { RawBuilder } from 'kysely'

/** A parameterized SQL fragment. Values interpolated with `${}` are always bound parameters, never concatenated. */
export type SQL = RawBuilder<unknown>

/**
 * Kysely's `sql` tag with the helper names the adapter already uses: `join`, `raw` and `identifier` (Kysely `id`).
 * Dynamic identifiers must come from the compiled schema, never from user input.
 */
export const sql = Object.assign(((strings: TemplateStringsArray, ...parameters: unknown[]) => kysely(strings, ...parameters)) as typeof kysely, kysely, { identifier: (...names: string[]) => {
  const name = names[0]
  // Only a compiler-generated owner qualifier may introduce another identifier.
  if (name && /^aonida_owner_[a-f0-9]{48}\.[a-z_][a-z0-9_]*$/.test(name))
    return kysely.id(...name.split('.'), ...names.slice(1))
  return kysely.id(...names)
} })
