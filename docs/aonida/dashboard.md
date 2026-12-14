# Dashboard extensions

The built-in Dashboard is part of the installed framework. Configure a browser entry and optional stylesheet in `app.config.ts`:

```ts
export default defineConfig({
  database: { url: process.env.DATABASE_URL! },
  models: [articles],
  dashboard: {
    entry: './src/dashboard/index.tsx',
    styles: './src/dashboard/global.css',
  },
})
```

The entry exports a `DashboardConfig` from `aonida/dashboard`. Register pages and extensions through this typed contract. Match each browser extension ID to its server module name. Browser code must not import server app implementation, credentials, database code, or server-only module implementations.

Import `aonida/dashboard.css` in the application stylesheet before application overrides. Keep custom CSS and browser environment values in the Dashboard application boundary.

## Contributions and replacements

Use `routes` to add pages, `actions` to add commands and `widgets` to render components in existing zones. Route and action IDs are local to the extension. For example, an extension named `orders` can register the action `inspect` with label key `modules.orders.inspect`. The ID must match `^[a-z][a-zA-Z0-9-]{0,62}$`. A dotted action ID can pass TypeScript and still fail Dashboard registration.

Use `modelViews.orderActivity.CollectionRoute` to replace the collection view for just that model. Use `views.CollectionRoute` for a default replacement across models. Register only one replacement per view and scope. Keep permissions and access rules on the server even when a command has an availability condition.

For a route with label `modules.catalog.guide`, declare `dashboardTranslations: { en: { guide: 'Venue guide' } }` on the server module named `catalog`. The module namespace is added automatically. Register the route on the matching browser extension. Without the translation, the navigation label can fall back to “This action is unavailable.” even when the route is accessible.
