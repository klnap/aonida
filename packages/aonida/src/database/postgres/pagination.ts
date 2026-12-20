import type { Executor } from './types.js'
import { rowsOf } from './result.js'
import { OperationError } from '../../errors.js'
import { cursorContext, decodeCursor, encodeCursor } from '../../../../modules/content/public/cursor.js'
import { pageMetadata, type NormalizedPagination } from '../../../../modules/content/pagination.js'

import { sql, type SQL } from './orm/sql.js'
import type { CursorKey } from '../../../../modules/content/public/cursor.js'

export interface KeyColumn {
  readonly expression: SQL
  readonly direction: 'asc' | 'desc'
  readonly nulls?: 'first' | 'last'
  readonly nullable?: boolean
}

/** Bind text in the database expression's native type. NULL is its own ordered group. */
export function keyset(columns: readonly KeyColumn[], keys: readonly CursorKey[] | undefined, reverse = false, inclusive = false) {
  if (!columns.length || (keys && keys.length !== columns.length)) throw new TypeError('Invalid ordering boundary.')
  const order: SQL[] = []
  const alternatives: SQL[] = []
  const equal: SQL[] = []
  for (const [i, column] of columns.entries()) {
    const field = column.expression
    const asc = (column.direction === 'asc') !== reverse
    const first = (column.nulls ? column.nulls === 'first' : column.direction === 'desc') !== reverse
    order.push(sql`${field} ${asc ? sql`ASC` : sql`DESC`} NULLS ${first ? sql`FIRST` : sql`LAST`}`)
    if (!keys) continue
    const key = keys[i]
    const includeEqual = inclusive && i === columns.length - 1
    const operator = asc ? (includeEqual ? sql`>=` : sql`>`) : (includeEqual ? sql`<=` : sql`<`)
    const compare = key === null
      ? (first ? (includeEqual ? sql`true` : sql`${field} IS NOT NULL`) : (includeEqual ? sql`${field} IS NULL` : sql`false`))
      : sql`(${field} ${operator} ${key}${first || column.nullable === false ? sql`` : sql` OR ${field} IS NULL`})`
    alternatives.push(sql`(${sql.join([...equal, compare], sql` AND `)})`)
    equal.push(key === null ? sql`${field} IS NULL` : sql`${field} = ${key}`)
  }
  return { order: sql.join(order, sql`, `), predicate: keys ? sql`(${sql.join(alternatives, sql` OR `)})` : sql`true`,
    keys: sql`jsonb_build_array(${sql.join(columns.map(({ expression }) => sql`(${expression})::text`), sql`, `)})` }
}

export interface WindowRequest {
  readonly plan: NormalizedPagination
  readonly secret: string | undefined
  readonly binding: unknown
}

interface MatchingQuery extends WindowRequest {
  readonly prefix?: SQL
  readonly select: SQL
  /** One row per authorized resource, ending in a WHERE predicate. */
  readonly from: SQL
  readonly order: readonly KeyColumn[]
  readonly count?: SQL
}

/** Caller supplies a snapshot executor. Count and existence probes never hydrate resources. */
export async function databaseWindow(executor: Executor, query: MatchingQuery) {
  const { plan, order, from, prefix = sql``, secret } = query
  const { limit, offset } = plan
  const cursor = plan.mode === 'cursor'
  const context = cursor ? cursorContext(query.binding) : ''
  if (cursor && !secret) throw new OperationError('INVALID_CURSOR', 'Configure a cursor secret to enable cursor navigation.')
  const token = plan.before ?? plan.after
  const reverse = !!plan.before
  const boundary = token && secret ? decodeCursor(secret, context, token, order.length + 1) : undefined
  if (token && !boundary) throw new OperationError('INVALID_CURSOR', 'Invalid or incompatible pagination cursor.')
  const keys = boundary?.slice(1)
  // Returning from an empty window must include the anchor if it still exists.
  const inclusive = boundary?.[0] === (reverse ? 'before' : 'after')
  const seek = keyset(order, keys, reverse, inclusive)
  const predicate = seek.predicate
  const read = async (statement: SQL) => rowsOf(await executor.execute(sql`${prefix} ${statement}`))
  const total = plan.total ? Number((await read(query.count ?? sql`SELECT count(*) AS total_docs ${from}`))[0]?.total_docs) : undefined
  const lookahead = total === undefined || !!keys
  const rows = total !== undefined && offset >= total ? [] : await read(sql`
    SELECT ${query.select}${cursor ? sql`, ${seek.keys} AS __boundary` : sql``} ${from}
    ${keys ? sql` AND ${predicate}` : sql``} ORDER BY ${seek.order}
    LIMIT ${limit + Number(lookahead)}${offset ? sql` OFFSET ${offset}` : sql``}`)
  const more = lookahead ? rows.length > limit : offset + rows.length < total!
  const page = rows.slice(0, limit)
  if (reverse) page.reverse()
  const oppositeOrder = order.length === 1 && order[0]?.nullable === false ? sql` ORDER BY ${seek.order}` : sql``
  const opposite = keys ? (await read(sql`SELECT 1 ${from} AND ${keyset(order, keys, !reverse, !inclusive).predicate}${oppositeOrder} LIMIT 1`)).length > 0
    : !rows.length && offset > 0 && total === undefined && (await read(sql`SELECT 1 ${from} LIMIT 1 OFFSET ${offset - limit}`)).length > 0
  const prev = reverse ? more : opposite
  const next = reverse ? opposite : more
  function encode(index: number, direction: string) {
    const values = page[index]?.__boundary ?? keys
    if (!Array.isArray(values)) throw new OperationError('INVALID_CURSOR', 'Missing ordering boundary.')
    const result = encodeCursor(secret!, context, [page.length ? null : direction, ...values])
    if (result.length > 4096) throw new OperationError('INVALID_CURSOR', 'Ordering values exceed the cursor size limit.')
    return result
  }
  const pagination = pageMetadata(plan, page.length, {
    prev, next, ...(total === undefined ? {} : { total }),
    prevCursor: cursor && prev ? encode(0, 'before') : null,
    nextCursor: cursor && next ? encode(page.length - 1, 'after') : null,
  })
  if (cursor) for (const row of page) delete row.__boundary
  return { rows: page, pagination }
}
