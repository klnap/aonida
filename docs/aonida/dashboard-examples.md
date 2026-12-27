# Dashboard examples

The Playground includes opt-in examples for the public Dashboard extension and model-defaults APIs. They are disabled by default. Enable browser extensions with `PUBLIC_DASHBOARD_EXAMPLES=1` when starting or building the Playground. Enable the separate model-defaults example with `PLAYGROUND_MODEL_DEFAULTS=1` in the server process. Both switches are intended for the Playground configuration.

## Use Cases

- A team can try a custom article editor and compare it with the built-in editor while keeping the same model and document workflow.
- An application developer can add a scoped SEO panel, wrap a field control while preserving the built-in input, or add an action to a document page through the Dashboard declaration API.
- A module author can register an owner-scoped page action through `DashboardExtension` and inspect how module contributions compose with application extensions.
- A developer can enable model defaults in the Playground to see inherited dashboard column settings on opted-in models.

## Example Usage

The browser example is in `apps/playground/dashboard/examples.tsx`. It registers application declarations and a module-owned plan, then `dashboard/config.tsx` adds them only when the opt-in flag is enabled.

```tsx
import { Dashboard } from 'aonida/dashboard'
import type { DashboardInjectionContext } from 'aonida/dashboard'

function SeoAside({ context }: { readonly context: DashboardInjectionContext }) {
  return <aside>SEO guidance for {context.model ?? 'this document'}.</aside>
}

export default Dashboard({
  extensions: [
    { name: 'article-seo', zone: 'page.aside', models: ['articles'], views: ['document'], component: SeoAside },
  ],
})
```

Extension components receive `{ context, children? }`. Use `wrap` when a custom layout should preserve the built-in content, and reserve `replace` for a component that renders the full target itself. The Playground's slug control is registered only for the existing `articles.slug` field. Keep browser components free of server app, database, provider, and credential imports. Extension visibility does not grant authorization. Backend operations remain responsible for access checks. See [Dashboard extension plans](extension-plan.md) for target behavior, conflicts, and scoping.

The model-defaults example is in `apps/playground/examples/model-defaults.ts`. It gives `categories` and the `example` module a wide `name` column. Other root models opt out because they may have different fields. It does not alter model storage or access rules. Model defaults can affect generated schema when they include localization or lifecycle settings, so review migrations before applying such changes. See [Model defaults](model-defaults.md) for inheritance and safety details.
