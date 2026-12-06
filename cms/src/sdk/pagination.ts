/** Configuration for page-based Content API queries. */
export interface PagePaginationOptions {
  readonly page?: number
  readonly limit?: number
  readonly includeTotal?: boolean
}

/** Configuration for cursor-based Content API queries. */
export interface CursorPaginationOptions {
  readonly after?: string
  readonly limit?: number
}

/** Pure helpers for the Content API's page and cursor modes. */
export const pagination = {
  pages<const Options extends PagePaginationOptions>(options: Options): Options & { readonly mode: 'page' } {
    return { ...options, mode: 'page' }
  },
  infinite<const Options extends CursorPaginationOptions>(options: Options): Options & { readonly mode: 'cursor' } {
    return { ...options, mode: 'cursor' }
  },
}
