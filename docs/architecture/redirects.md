# Native Redirects

Redirects are an optional native module. Register `redirectsModule()` for manual management, or pass typed path configuration to enable publication-driven rules. PostgreSQL creates the additive `cms_redirect_rule` table through the normal reviewed migration flow. Runtime startup never applies migrations.

```ts
import { redirectsModule } from '@aonida/cms'

export default {
  modules: [redirectsModule()], // manual-only
  // For automatic redirects, the configured model must have publishing enabled.
  // modules: [redirectsModule({ paths: {
  //   articles: { path: '/articles/[category.slug]/[slug]' },
  //   landing: { paths: { en: '/en/[slug]', fr: '/fr/[slug]' } },
  //   about: { getPath: ({ document, locale }) => locale === 'fr'
  //     ? `/a-propos/${String(document.slug ?? '')}` : `/about/${String(document.slug ?? '')}` },
  // }, localePrefixes: { en: '', fr: '/fr' } })],
}
```

`paths` keys are native model or singleton IDs. `path` is a static site-relative template; bracketed field paths may traverse registered nested group fields. Configuration fails when a template refers to an unregistered path. Localized values are resolved from the specific published locale. `paths` chooses a distinct template per locale and requires a localized model. `getPath` receives the composed published document for that locale and its locale code; return `null` when no path exists. Prefixes are explicit per locale when configured; every locale that should generate a path must have an entry. Missing locale templates, prefixes, or values do not fall back to another locale. Cross-document dependencies are unsupported: changing a referenced document does not recalculate other documents' paths. Static and custom paths should return the browser-requested percent-encoded spelling for sources.

## Rule behavior

- Only 301 and 302 are supported. Automatic rules are enabled 301 rules.
- Source and destination are site-relative paths. Absolute, protocol-relative, host-like, backslash, control-character, empty, source-fragment, and self-reference inputs are rejected. Destination fragments are retained.
- Normalization rejects backslashes and control characters before trimming, then adds a leading slash, collapses repeated slashes, resolves literal and percent-encoded dot segments, and strips a trailing slash other than `/`. This deliberately rejects leading or trailing control whitespace that the reference trims away. It does not decode or reorder the query string: parameter order, repeated keys, empty values, and percent escapes are preserved. Resolution uses the browser-serialized pathname plus exact query as its key; fragments do not participate in lookup or graph traversal. Preserve the percent-encoded spelling the browser requests for source paths (including non-ASCII segments); the CMS retains the stored spelling and does not rewrite it.
- Source uniqueness includes disabled rules. Exact lookup is indexed. Disabled rules do not participate in cycle checks.
- Each enabled write walks forward through enabled destinations, rejecting cycles and chains that exceed the verified 1,000-hop bound. This is a bounded forward check, not a graph-wide audit. The module does not repair or compact old chains.
- Manual rules win over publication automation. An identical automatic rule is retained. A changed automatic rule is updated only while its origin remains automatic. Saving an automatic rule manually changes its origin to manual; disabling it manually does the same. Deleting a rule is deliberate and does not cause it to be reclaimed on an unchanged publication. A later actual transition may create a new rule for that source.
- First publication, draft changes, unchanged publications, unpublication, deletion, and revision restoration without a changed published path create no redirect. A changed path from an existing published representation creates an automatic rule. A rule conflict rejects and rolls back that publication transaction.
- Locale-specific publishes compare and update only that locale. Shared-field publication follows the existing publication projection and its affected locales. Publish-all, schedules, publication windows, Content Releases, and revision restoration use the same Operations Engine transaction and publication transition.

## Transactions, authorization, and events

Manual rule mutations and automatic publication transitions use the transaction-scoped PostgreSQL advisory lock `aonida:redirect-rule-graph`, then perform ownership and graph reads. Writes require the adapter's actual PostgreSQL READ COMMITTED transaction; unsupported isolation is rejected. The unique source constraint remains the final database guard. Redirect changes and publication content commit together. The PostgreSQL adapter uses the existing MikroORM transaction executor and pool.

The unique source B-tree serves exact resolution, duplicate checks, and each bounded graph step. The `updated_at` index supports the default management ordering; status, origin, and enabled indexes support their corresponding filtered lists. Search uses database-side substring matching and is not claimed to be index accelerated.

The module contributes `redirects:read`, `redirects:create`, `redirects:update`, `redirects:delete`, and `redirects:resolve`. Management operations enforce the first four through the existing authorization gate. Automatic publication changes run as trusted internal lifecycle work. Public lookup is opt-in with `contentAPI.redirectsPublic: true`; it exposes only enabled destination and status. This explicit anonymous-public setting is the current access configuration.

The `GET /api/content/v1/redirects?path=...` endpoint performs one exact indexed lookup. `runtime.content.resolveRedirect(path)` is available only when Redirects is registered and the public lookup setting is enabled. SDK clients expose `resolveRedirect(path)` and return `{ destinationPath, statusCode } | null`. Invalid input is a 400, an unavailable database is a 503, and a disabled or missing rule returns `null`. Management mutations append the standard `tbd.cms.redirect.changed.v1` Outbox event after the SQL change in the same transaction. Notes and user information are excluded from the event.

Publishable and Secret Key work is being integrated on a separate branch. The handoff is: anonymous lookup is permitted only under `redirectsPublic`; publishable keys require `redirects:resolve`; secret-key management uses `redirects:read/create/update/delete`. Key credentials remain principals under the existing authorization system. This branch does not add credential storage or key authentication.

## Consumer integration and cache responsibility

Add the Dashboard extension to trusted consumer code with `extensions: [redirectsDashboardExtension]` from `@aonida/cms/dashboard` so the navigation destination is registered only when the server reports the module. For a Next.js consumer, keep request matching and response construction in the website:

```ts
import { createClient } from '@aonida/sdk'
import { NextResponse, type NextRequest } from 'next/server'

const cms = createClient({ url: process.env.AONIDA_CONTENT_URL! })
export async function proxy(request: NextRequest) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return NextResponse.next()
  try {
    const rule = await cms.resolveRedirect(request.nextUrl.pathname + request.nextUrl.search)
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
