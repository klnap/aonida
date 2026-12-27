# Model defaults

`Config({ defaults: { models: ... } })` defines defaults for configurable model options. Root models inherit these options unless `inheritDefaults: false` is set on the model. Models contributed by a module do not inherit by default; set `inheritDefaults: true` on the module to opt in. A model's own `inheritDefaults` setting overrides the module choice. Explicit model values take precedence over defaults.

```ts
Config({
  defaults: {
    models: {
      singleton: false,
      localized: true,
      system: { createdAt: true, updatedAt: true, createdBy: true, updatedBy: true },
      lifecycle: {
        drafts: { autosave: { debounce: 1200, maxWait: 5000 } },
        revisions: true,
      },
      retention: { revisions: { limit: 100, maxAge: '180d' } },
    },
  },
  models: [Article],
  modules: [Module({ name: 'blog', inheritDefaults: true, models: [Category] })],
})

Model({ name: 'articles', inheritDefaults: false, localized: true, schema: { title: text() } })
```

`localized` is the boolean shorthand for document localization. Per-model `localization` remains available for the `document`, `field`, and `none` modes. The legacy `defaults.model` form remains accepted for compatibility. System flags are available in the compiled model and Dashboard metadata. The document inspector respects timestamp visibility. Actor flags do not grant access to user identities. Persistence retains its internal metadata. Revision retention `limit` and `maxAge` apply to revision history; a model's own retention and lifecycle settings take precedence. `maxAge` is a positive whole number of days such as `180d`. Technical models remain isolated from app defaults.

Changing localization or lifecycle settings can change generated schema. Review generated migrations and existing data before applying any migration. App initialization never applies migrations automatically.

Keep identity, table names, migration ownership, technical designation, fields, indexes and cross-field validation on each model. Other options share the model declaration contract. Security-sensitive settings such as access, encryption and public content apply to inheriting models only. Review each effective model before enabling them. An explicit setting replaces the corresponding default. System flags and lifecycle actions merge by key.

Autosave debounce ranges from 250 to 60000 ms. Optional `maxWait` bounds continuous edits and must be at least the debounce. The legacy `interval` form remains available. A zero revision limit leaves the count unbounded. On the next write, count and age limits apply within the current document and locale. Active drafts, required publication bases, named checkpoints and references from releases stay protected. Shorter retention can permanently remove unprotected history. Back up existing data and review the change before deployment.
