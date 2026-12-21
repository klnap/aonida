import type { Pool } from 'pg'
import { parseLayoutPreference } from 'aonida/contracts/dashboard'
import type { LayoutPreference, LayoutPreferenceState, StoredLayoutPreference } from 'aonida/contracts/dashboard'
import { parseTablePerspectives } from 'aonida/contracts/dashboard'
import type { StoredTablePerspectives, TablePerspectives } from 'aonida/contracts/dashboard'

export type LayoutSaveResult = StoredLayoutPreference | 'conflict'

/** Dashboard layout customization in the `auth` schema (migration 0028). Callers authorize humans; this layer only persists. */
export function createLayoutPreferences(pool: Pool) {
  const stored = (row: { payload: unknown; revision: number } | undefined): StoredLayoutPreference | undefined => {
    const preference = row && parseLayoutPreference(row.payload)
    // Unreadable stored data is ignored so one bad row can never break rendering.
    return preference && row ? { preference, revision: row.revision } : undefined
  }
  return {
    /** Personal DataGrid perspectives share the existing authenticated preference row and user FK. */
    async getTable(scope: string, userId: string): Promise<StoredTablePerspectives> {
      const { rows } = await pool.query<{ payload: unknown; revision: number }>('SELECT payload, revision FROM public.layout_preference WHERE scope = $1 AND "userId" = $2', [`grid.${scope}`, userId])
      const row = rows[0]
      return { preference: parseTablePerspectives(row?.payload) ?? { version: 1, items: [] }, revision: row?.revision ?? null }
    },
    async saveTable(scope: string, userId: string, value: TablePerspectives, expectedRevision: number | null): Promise<StoredTablePerspectives | 'conflict'> {
      const params = [`grid.${scope}`, userId, JSON.stringify(value)]
      const result = expectedRevision === null
        ? await pool.query<{ revision: number }>(
          `INSERT INTO public.layout_preference (scope, "userId", payload, "updatedBy") VALUES ($1, $2, $3::jsonb, $2)
           ON CONFLICT (scope, "userId") WHERE "userId" IS NOT NULL DO NOTHING RETURNING revision`, params)
        : await pool.query<{ revision: number }>(
          `UPDATE public.layout_preference SET payload = $3::jsonb, revision = revision + 1, "updatedAt" = clock_timestamp(), "updatedBy" = $2
           WHERE scope = $1 AND "userId" = $2 AND revision = $4 RETURNING revision`, [...params, expectedRevision])
      const row = result.rows[0]
      return row ? { preference: value, revision: row.revision } : 'conflict'
    },
    async get(scope: string, userId: string): Promise<LayoutPreferenceState> {
      const { rows } = await pool.query<{ userId: string | null; payload: unknown; revision: number }>(
        'SELECT "userId", payload, revision FROM public.layout_preference WHERE scope = $1 AND ("userId" = $2 OR "userId" IS NULL)', [scope, userId])
      const personal = stored(rows.find(row => row.userId !== null))
      const project = stored(rows.find(row => row.userId === null))
      return { ...(personal ? { personal } : {}), ...(project ? { project } : {}) }
    },
    async savePersonal(scope: string, userId: string, preference: LayoutPreference): Promise<StoredLayoutPreference> {
      const { rows } = await pool.query<{ revision: number }>(
        `INSERT INTO public.layout_preference (scope, "userId", payload, "updatedBy") VALUES ($1, $2, $3::jsonb, $2)
         ON CONFLICT (scope, "userId") WHERE "userId" IS NOT NULL
         DO UPDATE SET payload = EXCLUDED.payload, revision = layout_preference.revision + 1, "updatedAt" = clock_timestamp(), "updatedBy" = EXCLUDED."updatedBy"
         RETURNING revision`, [scope, userId, JSON.stringify(preference)])
      return { preference, revision: rows[0]!.revision }
    },
    async deletePersonal(scope: string, userId: string): Promise<void> {
      await pool.query('DELETE FROM public.layout_preference WHERE scope = $1 AND "userId" = $2', [scope, userId])
    },
    /** `expectedRevision` is `null` when no project default exists yet. A stale revision reports `conflict` and writes nothing. */
    async saveProject(scope: string, updatedBy: string, preference: LayoutPreference, expectedRevision: number | null): Promise<LayoutSaveResult> {
      const payload = JSON.stringify(preference)
      const result = expectedRevision === null
        ? await pool.query<{ revision: number }>(
          `INSERT INTO public.layout_preference (scope, "userId", payload, "updatedBy") VALUES ($1, NULL, $2::jsonb, $3)
           ON CONFLICT (scope) WHERE "userId" IS NULL DO NOTHING RETURNING revision`, [scope, payload, updatedBy])
        : await pool.query<{ revision: number }>(
          `UPDATE public.layout_preference SET payload = $2::jsonb, revision = revision + 1, "updatedAt" = clock_timestamp(), "updatedBy" = $3
           WHERE scope = $1 AND "userId" IS NULL AND revision = $4 RETURNING revision`, [scope, payload, updatedBy, expectedRevision])
      const row = result.rows[0]
      return row ? { preference, revision: row.revision } : 'conflict'
    },
    async deleteProject(scope: string, expectedRevision: number): Promise<'ok' | 'conflict'> {
      const result = await pool.query('DELETE FROM public.layout_preference WHERE scope = $1 AND "userId" IS NULL AND revision = $2', [scope, expectedRevision])
      return result.rowCount ? 'ok' : 'conflict'
    },
  }
}
export type LayoutPreferences = ReturnType<typeof createLayoutPreferences>
