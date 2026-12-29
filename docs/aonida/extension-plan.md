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

When a built-in action moves without a custom component, its scoped wrappers and configuration follow it. If the editor withholds the action, the destination renders neither the action nor its wrappers.

The original owner-scoped API remains available through `DashboardExtension({ id, plan })` and through `extensions` entries with `id` and `plan`. A plan entry uses `{ id, operation, target }`. IDs are stable within each extension owner and are namespaced as `owner.entry` in metadata. `before`, `after` and numeric `order` define deterministic placement within the same target. `?id` marks an optional positioning reference. Missing required references and cycles fail during registration. Single-target conflicts are rejected when filters overlap. Optional foreign anchors are ignored. Required anchors in another target are rejected because independent zones cannot order one another. Give the contribution a local anchor, or use `move` to place a supported contribution in the anchor's zone.

```ts
{ id: 'summary', operation: 'zone', target: 'page.aside', component: SummaryPanel },
{ id: 'audit', operation: 'zone', target: 'page.aside', component: AuditPanel, after: 'app.summary' }
```

When a module owner is disabled, its widgets and their positioning influence are removed. Remaining visible contributions are ordered from their own numeric order, stable identity and active local anchors.

## Built-in target inventory

The public `dashboardPlanTargetInventory` is the authoritative inventory exported by `aonida/dashboard`. Each record gives the stable target ID, target kind, built-in owner, accepted operations and context keys available from that target or its active view. All context values are optional. `zone` is valid only for a zone target. `configure`, `wrap`, `replace` and `remove` apply to either kind. A move destination must be a zone. A built-in action can move without a custom component only when its registry entry has a renderer.

| Target ID | Kind | Owner | Supported operations | Context |
| --- | --- | --- | --- | --- |
| `shell.root` | element | `aonida` | configure, wrap, replace, remove, move | view |
| `shell.sidebar` | element | `aonida` | configure, wrap, replace, remove, move | view |
| `shell.header` | element | `aonida` | configure, wrap, replace, remove, move | view |
| `shell.header.actions` | zone | `aonida` | zone, configure, wrap, replace, remove, move | view |
| `shell.main` | element | `aonida` | configure, wrap, replace, remove, move | view |
| `sidebar.header` | zone | `aonida` | zone, configure, wrap, replace, remove, move | view |
| `sidebar.navigation` | zone | `aonida` | zone, configure, wrap, replace, remove, move | view |
| `sidebar.footer` | zone | `aonida` | zone, configure, wrap, replace, remove, move | view |
| `page.root` | element | `aonida` | configure, wrap, replace, remove, move | model, documentId, locale, stage, view, canWrite |
| `page.header` | element | `aonida` | configure, wrap, replace, remove, move | model, documentId, locale, stage, view, canWrite |
| `page.heading` | element | `aonida` | configure, wrap, replace, remove, move | model, documentId, locale, stage, view, canWrite |
| `page.title` | element | `aonida` | configure, wrap, replace, remove, move | model, documentId, locale, stage, view, canWrite |
| `page.description` | element | `aonida` | configure, wrap, replace, remove, move | model, documentId, locale, stage, view, canWrite |
| `page.actions` | zone | `aonida` | zone, configure, wrap, replace, remove, move | model, documentId, locale, stage, view, canWrite |
| `page.toolbar` | zone | `aonida` | zone, configure, wrap, replace, remove, move | model, documentId, locale, stage, view, canWrite |
| `page.body` | element | `aonida` | configure, wrap, replace, remove, move | model, documentId, locale, stage, view, canWrite |
| `page.content` | zone | `aonida` | zone, configure, wrap, replace, remove, move | model, documentId, locale, stage, view, canWrite |
| `page.aside` | zone | `aonida` | zone, configure, wrap, replace, remove, move | model, documentId, locale, stage, view, canWrite |
| `section.root` | element | `aonida` | configure, wrap, replace, remove, move | model, documentId, locale, stage, view, canWrite |
| `section.header` | element | `aonida` | configure, wrap, replace, remove, move | model, documentId, locale, stage, view, canWrite |
| `section.title` | element | `aonida` | configure, wrap, replace, remove, move | model, documentId, locale, stage, view, canWrite |
| `section.description` | element | `aonida` | configure, wrap, replace, remove, move | model, documentId, locale, stage, view, canWrite |
| `section.actions` | zone | `aonida` | zone, configure, wrap, replace, remove, move | model, documentId, locale, stage, view, canWrite |
| `section.content` | zone | `aonida` | zone, configure, wrap, replace, remove, move | model, documentId, locale, stage, view, canWrite |
| `field.root` | element | `aonida` | configure, wrap, replace, remove, move | model, locale, view, field, schemaField, canWrite |
| `field.label` | element | `aonida` | configure, wrap, replace, remove, move | model, locale, view, field, schemaField, canWrite |
| `field.description` | element | `aonida` | configure, wrap, replace, remove, move | model, locale, view, field, schemaField, canWrite |
| `field.control` | element | `aonida` | configure, wrap, replace, remove, move | model, locale, view, field, schemaField, canWrite |
| `field.error` | element | `aonida` | configure, wrap, replace, remove, move | model, locale, view, field, schemaField, canWrite |
| `field.actions` | zone | `aonida` | zone, configure, wrap, replace, remove, move | model, locale, view, field, schemaField, canWrite |
| `editor.fields` | zone | `aonida` | zone, configure, wrap, replace, remove, move | model, documentId, locale, stage, view, canWrite |
| `editor.tabs` | zone | `aonida` | zone, configure, wrap, replace, remove, move | model, documentId, locale, stage, view, canWrite |
| `editor.status` | element | `aonida` | configure, wrap, replace, remove, move | model, documentId, locale, stage, view, canWrite |
| `editor.save` | element | `aonida` | configure, wrap, replace, remove, move | model, documentId, locale, stage, view, canWrite |
| `editor.publish` | element | `aonida` | configure, wrap, replace, remove, move | model, documentId, locale, stage, view, canWrite |
| `editor.preview` | element | `aonida` | configure, wrap, replace, remove, move | model, documentId, locale, stage, view, canWrite |
| `editor.metadata` | zone | `aonida` | zone, configure, wrap, replace, remove, move | model, documentId, locale, stage, view, canWrite |
| `editor.revisions` | zone | `aonida` | zone, configure, wrap, replace, remove, move | model, documentId, locale, stage, view, canWrite |
| `editor.localization` | zone | `aonida` | zone, configure, wrap, replace, remove, move | model, documentId, locale, stage, view, canWrite |

The built-in owner is `aonida`. Application declarations compile under the `app` owner and module declarations use their registered module owner. The inventory intentionally does not claim ownership of module or application slots.

`ExtensionPoint` applies replacement, configuration, wrapping, removal and movement to its standard children, then renders registered zone contributions. Pass `automatic={false}` to leave placement to explicit `<Slot name="..." />` children. A slot resolves the same compiled plan, with recursion protection. The compiled plan is indexed by target and scoped to each Dashboard instance. `dashboardPlanTargets` lists the built-in target names for tooling; custom target strings remain supported.

Extensions are trusted application UI. Server authorization remains authoritative; extension visibility and context do not grant permissions.

Field filters match the schema path (for example `slug`) or the current form path. Use `context.schemaField` to look up the definition and `context.field` to bind the control to its current locale or shared value. Respect `context.canWrite` and keep validation attached to that same form path.

Use multi-item zones such as `page.aside` and `page.actions` for additions and move destinations. A single element such as `field.control` accepts a replacement or wrapper. A contribution can itself be targeted by its namespaced identity, for example `wrap: 'myBlog.seo'`. Application shorthand uses the owner `app`. Disjoint model, view or field scopes can supply different replacements. Empty filters, overlapping replacements, conflicting moves and cyclic targets are registration errors. Use React lazy components for expensive contributions. Each contribution has a Suspense boundary.
