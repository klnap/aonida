import { sql as kysely } from 'kysely'
import type { RawBuilder } from 'kysely'

/** A parameterized SQL fragment. Values interpolated with `${}` are always bound parameters, never concatenated. */
export type SQL = RawBuilder<unknown>

/**
 * Kysely's `sql` tag with the helper names the adapter already uses: `join`, `raw` and `identifier` (Kysely `id`).
 * Dynamic identifiers must come from the compiled schema, never from user input.
 */
export const sql = Object.assign(((strings: TemplateStringsArray, ...parameters: unknown[]) => kysely(strings, ...parameters)) as typeof kysely, kysely, { identifier: kysely.id })
