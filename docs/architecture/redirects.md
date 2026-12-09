# Native Redirects

Redirects are an optional native module. Register `redirectsModule()` for manual management, or pass typed path configuration to enable publication-driven rules. PostgreSQL creates the additive scope registry and rule table through the normal reviewed migration flow. Runtime startup never applies migrations.

```ts
import { redirectsModule } from '@aonida/cms'

export default {
  modules: [redirectsModule()], // manual-only
  // For automatic redirects, the configured model must have publishing enabled.
  // modules: [redirectsModule({ paths: {
  //   articles: { scopes: {
  //     website: { path: '/articles/[category.slug]/[slug]', localePrefixes: { en: '', fr: '/fr' } },
  //     guide: { paths: { en: '/guide/[slug]', fr: '/guide/[slug]' } },
  //   } },
  //   landing: { path: '/[slug]' }, // legacy/default scope mapping
  //   about: { scopes: { website: { getPath: ({ document, locale }) => locale === 'fr'
  //     ? `/a-propos/${String(document.slug ?? '')}` : `/about/${String(document.slug ?? '')}` } } },
  // } })],
}
```

`paths` keys are native model or singleton IDs. A direct path definition retains the original contract and belongs to the `default` scope. Use `{ scopes: { <scopeKey>: <path options> } }` for explicit associations; a model can participate in any number of scopes, but only those listed generate redirects. Scope keys refer to the database-managed scope registry. Their shape is validated at startup; a missing scope produces a clear publication error, so administrators can provision scopes in Dashboard before adding the corresponding deployment config without a startup dependency cycle. `path` is a site-relative template; bracketed field paths may traverse registered nested group fields. Localized values resolve from the published locale. `paths` selects templates per locale and requires a localized model. `getPath` receives the composed published document for that locale and code; return `null` when no path exists. Put locale prefixes on each scope's path options; the legacy top-level `localePrefixes` applies only to legacy/default paths. Missing locale templates, prefixes, or values do not fall back. Cross-document dependencies are unsupported. Return browser-requested percent-encoded source spellings.

## Redirect scopes

Scopes are project-wide namespaces with stable UUIDs and unique lowercase keys. Dashboard manages their names and descriptions; keys are immutable after creation. PostgreSQL seeds the `default` scope with stable ID `00000000-0000-4000-8000-000000000001`. Existing unscoped rules are migrated into it without changing their rule IDs, source, destination, status, enabled state, origin, notes, or timestamps. New scopes are not tenants or authorization boundaries. A scope cannot be deleted while it contains rules, while active module config references its key, or when it is the `default` compatibility scope. Remove path config and its rules first; there is no cascade or automatic reassignment.

Every rule has exactly one `scope_id`; source uniqueness is `(scope_id, source_path)`. The same path can therefore exist in independent site graphs. Graph walks, duplicate checks, ownership and enabled lookup use one scope only. The global transaction advisory lock is retained for all rule and scope mutations. A publication affecting several configured scopes processes scope keys in sorted order and writes all resulting redirects under the existing outer publication transaction; any graph conflict rolls back every scope transition and the content publication.

`GET /api/content/v1/redirects?scope=guide&path=...` and `client.resolveRedirect({ scope: 'guide', path: '/getting-started' })` select an explicit namespace. Unknown scope returns `UNKNOWN_SCOPE`/404; disabled and missing rules return `null`. There is no cross-scope search or fallback. For compatibility, omitting `scope` and calling the older `resolveRedirect(path)` resolves only `default`. Management list accepts `scopeKey`; omitting it shows all scopes, with the scope identity returned on each row. Rule edits cannot change scope; moving a rule requires deliberate delete and create with fresh uniqueness and graph validation.

A Next.js application uses the SDK from its own server-side request boundary and chooses the scope explicitly. For example, a Route Handler or application-owned routing adapter can resolve the current URL and construct the HTTP response:

```ts
import { cms, upstream } from '@/cms/client'

export async function resolveIncomingRedirect(request: Request): Promise<Response | null> {
  const current = new URL(request.url)
  const rule = await upstream(() => cms().resolveRedirect({
    scope: 'website',
    path: current.pathname + current.search,
  }))
  return rule ? Response.redirect(new URL(rule.destinationPath, current), rule.statusCode) : null
}
```

The application decides which requests to check, where redirect lookup fits its route precedence, and how to handle lookup outages. Keep the explicit scope in application configuration; do not infer it from forwarded host headers. The CMS response does not itself match incoming requests or emit HTTP redirects.

## Rule behavior

- Only 301 and 302 are supported. Automatic rules are enabled 301 rules.
- Source and destination are site-relative paths. Absolute, protocol-relative, host-like, backslash, control-character, empty, source-fragment, and self-reference inputs are rejected. Destination fragments are retained.
- Normalization rejects backslashes and control characters before trimming, then adds a leading slash, collapses repeated slashes, resolves literal and percent-encoded dot segments, and strips a trailing slash other than `/`. This deliberately rejects leading or trailing control whitespace that the reference trims away. It does not decode or reorder the query string: parameter order, repeated keys, empty values, and percent escapes are preserved. Resolution uses the browser-serialized pathname plus exact query as its key; fragments do not participate in lookup or graph traversal. Preserve the percent-encoded spelling the browser requests for source paths (including non-ASCII segments); the CMS retains the stored spelling and does not rewrite it.
- Source uniqueness includes disabled rules within one scope. Exact lookup is indexed. Disabled rules do not participate in cycle checks.
- Each enabled write walks forward through enabled destinations, rejecting cycles and chains that exceed the verified 1,000-hop bound. This is a bounded forward check, not a graph-wide audit. The module does not repair or compact old chains.
- Manual rules win over publication automation. An identical automatic rule is retained. A changed automatic rule is updated only while its origin remains automatic. Saving an automatic rule manually changes its origin to manual; disabling it manually does the same. Deleting a rule is deliberate and does not cause it to be reclaimed on an unchanged publication. A later actual transition may create a new rule for that source.
- First publication, draft changes, unchanged publications, unpublication, deletion, and revision restoration without a changed published path create no redirect. A changed path from an existing published representation creates an automatic rule. A rule conflict rejects and rolls back that publication transaction.
- Locale-specific publishes generate path transitions for that locale; when the operation also publishes shared fields, it compares the previous and resulting published paths for every affected live locale. Publish-all snapshots the published locale paths before and after the batch. Schedules, publication windows, and Content Releases use the same Operations Engine transaction and publication transition. Revision restoration only changes working state; a later publication generates a redirect if the published path actually changes.

## Transactions, authorization, and events

Manual rule mutations and automatic publication transitions use the transaction-scoped PostgreSQL advisory lock `aonida:redirect-rule-graph`, then perform ownership and graph reads. Writes require the adapter's actual PostgreSQL READ COMMITTED transaction; unsupported isolation is rejected. The unique source constraint remains the final database guard. Redirect changes and publication content commit together. The PostgreSQL adapter uses the existing MikroORM transaction executor and pool.

The composite `(scope_id, source_path)` B-tree serves exact resolution, duplicate checks, and each bounded graph step. Scope-leading updated, status, origin, and enabled indexes support filtered management lists. Search uses database-side substring matching and is not claimed to be index accelerated.

The module contributes `redirects:read`, `redirects:create`, `redirects:update`, `redirects:delete`, `redirects:resolve`, and `redirects:scopes-{read,create,update,delete}`. Management operations enforce them through the existing authorization gate. Automatic publication changes run as trusted internal lifecycle work. Public lookup is opt-in with `contentAPI.redirectsPublic: true`; it exposes only enabled destination and status. This explicit anonymous-public setting is the current access configuration.

The `GET /api/content/v1/redirects?scope=...&path=...` endpoint performs one exact indexed lookup. `runtime.content.resolveRedirect({ scope, path })` is available only when Redirects is registered and public lookup is enabled. SDK clients expose `resolveRedirect({ scope, path })` and return `{ destinationPath, statusCode } | null`. The older string form maps to `default`. Invalid input is a 400, an unknown scope is a 404, an unavailable database is a 503, and a disabled or missing rule returns `null`. Management mutations append the standard `tbd.cms.redirect.changed.v1` Outbox event in the same transaction; before/after records include scope UUID and key. Notes and user information are excluded.

Publishable and Secret Key work is being integrated on a separate branch. The handoff is: anonymous lookup is permitted only under `redirectsPublic`; publishable keys require `redirects:resolve`; secret-key management uses `redirects:read/create/update/delete` and scope administration uses `redirects:scopes-read/create/update/delete`. Key credentials remain principals under the existing authorization system. This branch does not add credential storage or key authentication.

## Consumer integration and cache responsibility

Add the Dashboard extension to trusted consumer code with `extensions: [redirectsDashboardExtension]` from `@aonida/cms/dashboard` so the navigation destination is registered only when the server reports the module. For a Next.js consumer, keep request matching and response construction in the website:

```ts
import { createClient } from '@aonida/sdk'
import { NextResponse, type NextRequest } from 'next/server'

const cms = createClient({ url: process.env.AONIDA_CONTENT_URL! })
export async function proxy(request: NextRequest) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return NextResponse.next()
  try {
    const rule = await cms.resolveRedirect({ scope: 'website', path: request.nextUrl.pathname + request.nextUrl.search })
    return rule ? NextResponse.redirect(new URL(rule.destinationPath, request.url), rule.statusCode) : NextResponse.next()
  } catch {
    return NextResponse.next() // This consumer chooses fail-open behavior.
  }
}
export const config = { matcher: ['/((?!api|_next|favicon.ico).*)'] }
```

The consumer owns request matching, method policy, route precedence, redirect response construction, cache policy, and outage behavior. The CMS does not intercept its Dashboard or Management routes. Changing or deleting a CMS rule cannot invalidate a 301 already cached by a browser or CDN; consumers must account for permanent redirect caching at their own edge.

## Reference and deliberate adaptation

Primary source: [`@klnap/payload-redirect` 0.4.20](https://github.com/klnap/payload-redirect), commit `f8d98b53abe515344e2eef1b6135ec559c6247ff` (2026-12-08), MIT. Its URL normalization, browser request-key graph traversal, 1,000-hop bound, manual ownership protection, prior-published transition logic, and transaction-scoped advisory-lock approach informed this native implementation. The upstream regression corpus reviewed includes normalization, duplicate, disabled-rule, browser-equivalent-cycle, chain-limit, ownership-race, localized and scheduled publication, transaction, and Next.js proxy tests. Applicable MIT notice is retained in [`../third-party/payload-redirect-MIT.txt`](../third-party/payload-redirect-MIT.txt).

This module uses Aonida's `Module`, Operations Engine, PostgreSQL adapter, Management authorization, Content API, SDK, and Outbox instead of Payload's collections, hooks, and Local API. It deliberately omits external URL rules and Payload-specific hooks/admin schema. It does not copy the reference benchmark numbers; native performance must be measured against Aonida's own PostgreSQL fixtures.
