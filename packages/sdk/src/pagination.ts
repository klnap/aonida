import type { CursorPaginationInput, PagePaginationInput } from './contracts.js'
export type { CursorPaginationInput, PagePaginationInput, Pagination, PaginationConfig, PaginationInput, PaginationResult, Paginated } from './contracts.js'
export type PagePaginationOptions = Omit<PagePaginationInput, 'mode'>
export type CursorPaginationOptions = Omit<CursorPaginationInput, 'mode'>
export const pagination = {
  pages<const Options extends PagePaginationOptions>(options: Options): Options & { readonly mode: 'page' } { return { ...options, mode: 'page' } },
  infinite<const Options extends CursorPaginationOptions>(options: Options): Options & { readonly mode: 'cursor' } { return { ...options, mode: 'cursor' } },
}

import type { Paginated, PaginationInput } from './contracts.js'
import type { PaginationIterationOptions, PaginationIterator, PaginationPage } from './types.js'

export type IterationMode<P> = P extends false ? false : P extends { mode: 'cursor' } ? P :
  P extends { page: number } | { mode: 'page' } ? P : { mode: 'cursor' } & Pick<P, keyof P & 'total'>

/** Both transports supply an authorized, single-window read. State belongs to each traversal. */
export function iteratePages<T, P extends PaginationInput | undefined>(
  read: (request: PaginationInput) => Promise<Paginated<T, PaginationInput>>,
  pagination: P,
  options: PaginationIterationOptions = {},
): PaginationIterator<T, IterationMode<P>> {
  const { signal, maxItems, maxPages } = options
  for (const bound of [maxItems, maxPages]) {
    if (bound !== undefined && (!Number.isSafeInteger(bound) || bound < 0)) throw new RangeError('Invalid iteration bound.')
  }
  async function* pages(): AsyncGenerator<PaginationPage<T, IterationMode<P>>> {
    const initial: PagePaginationInput | CursorPaginationInput = typeof pagination === 'object' ? pagination : {}
    const numbered = initial.mode === 'page' || 'page' in initial
    let request: Exclude<PaginationInput, true> = pagination === false ? false : numbered ? initial : { ...initial, mode: 'cursor' }
    let remaining = maxItems ?? Infinity
    const backward = initial.mode === 'cursor' && initial.before !== undefined
    let anchor = initial.mode === 'cursor' ? initial.before ?? initial.after : undefined
    let span = 1
    let steps = 0
    for (let n = 0; remaining > 0 && n < (maxPages ?? Infinity) && !signal?.aborted; n++) {
      if (request && request.mode === 'cursor' && remaining !== Infinity)
        request = { ...request, limit: Math.min(request.limit ?? 20, remaining) }
      const response = await read(request)
      if (signal?.aborted) return
      const info = response.pagination
      let continuation: Exclude<PaginationInput, true> | undefined
      if (info && request && info.mode === 'cursor' && request.mode === 'cursor') {
        const direction = backward ? 'prev' : 'next'
        const token = info.nav.cursors[direction]
        if (info.nav.has[direction] !== Boolean(token) || (token && !response.results.length)) throw new TypeError('Invalid pagination response.')
        if (token) {
          if (token === (request.before ?? request.after) || token === anchor) throw new TypeError('Pagination cursor did not advance.')
          // Brent's cycle detection retains a single checkpoint even for long traversals.
          if (++steps === span) { anchor = token; steps = 0; span *= 2 }
          continuation = backward ? { ...request, before: token } : { ...request, after: token }
        }
      } else if (info && request && info.mode === 'page' && request.mode !== 'cursor') {
        const next = info.nav.pages.next
        if (info.page !== (request.page ?? 1) || info.nav.has.next !== (next !== null) ||
            (next !== null && (!response.results.length || next !== info.page + 1))) throw new TypeError('Invalid pagination response.')
        if (next !== null) continuation = { ...request, page: next }
      } else if (request !== false || info !== false) throw new TypeError('Invalid pagination response.')
      const results = response.results.length > remaining ? response.results.slice(0, remaining) : response.results
      remaining -= results.length
      yield { results, pagination: info } as PaginationPage<T, IterationMode<P>>
      if (continuation === undefined) return
      request = continuation
    }
  }
  return { pages, async *[Symbol.asyncIterator]() {
    for await (const page of pages()) for (const item of page.results) {
      if (signal?.aborted) return
      yield item
    }
  } }
}
