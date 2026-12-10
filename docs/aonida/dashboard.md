# Dashboard extensions

The built-in Dashboard is part of the installed framework. Configure a browser entry and optional stylesheet in `aonida.config.ts`:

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

The entry exports a `DashboardConfig` from `@aonida/cms/dashboard`. Register pages and extensions through this typed contract. Feature-specific server and browser contributions should use the same stable module ID. Browser code must not import server Runtime, credentials, database code, or server-only module implementations.

Import `@aonida/cms/dashboard.css` in the application stylesheet before application overrides. Keep custom CSS and browser environment values in the Dashboard application boundary.
