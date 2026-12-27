# Dashboard extension plan

The `Dashboard` config helper accepts application-level declarations and returns the configuration for `mountDashboard`:

```tsx
import { Dashboard } from 'aonida/dashboard'

export default Dashboard({
  extensions: [
    { name: 'seo', zone: 'page.aside', models: ['articles'], component: SeoPanel },
    { name: 'slug', replace: 'field.control', models: ['articles'], fields: ['slug'], component: SlugControl },
    { name: 'wrapper', wrap: 'page.title', component: TitleWrapper },
    { name: 'move-publish', move: 'editor.publish', to: 'page.toolbar' },
  ],
})
```

Each declaration has one operation. `zone`, `replace`, `wrap`, `configure` and `remove` take the target name as their value. `move` takes the source target and requires `to`; it can omit `component` when the destination target supplies its built-in renderer to `ExtensionPoint`. Components receive `{ context, children? }`. Filters for `models`, `views` and `fields` constrain where the operation applies.

The original owner-scoped API remains available through `DashboardExtension({ id, plan })` and through `extensions` entries with `id` and `plan`. A plan entry uses `{ id, operation, target }`. IDs are stable within each extension owner and are namespaced as `owner.entry` in metadata. `before`, `after` and numeric `order` define deterministic placement; `?id` marks an optional positioning reference. Missing required references and cycles fail during registration. Single-target conflicts are rejected when their filters overlap.

`ExtensionPoint` applies replacement, configuration, wrapping, removal and movement to its standard children, then renders registered zone contributions. Pass `automatic={false}` to leave placement to explicit `<Slot name="..." />` children. A slot resolves the same compiled plan, with recursion protection. The compiled plan is indexed by target and scoped to each Dashboard instance. `dashboardPlanTargets` lists the built-in target names for tooling; custom target strings remain supported.

Extensions are trusted application UI. Server authorization remains authoritative; extension visibility and context do not grant permissions.

Use multi-item zones such as `page.aside` and `page.actions` for additions and move destinations. A single element such as `field.control` accepts a replacement or wrapper. A contribution can itself be targeted by its namespaced identity, for example `wrap: 'myBlog.seo'`. Application shorthand uses the owner `app`. Disjoint model, view or field scopes can supply different replacements. Empty filters, overlapping replacements, conflicting moves and cyclic targets are registration errors. Use React lazy components for expensive contributions. Each contribution has a Suspense boundary.
