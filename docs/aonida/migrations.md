# PostgreSQL and migrations

PostgreSQL is the supported persistence foundation. Create and review application-owned migrations explicitly:

```sh
bun run aonida migration:create add_articles
bun run aonida migration:status
bun run aonida migrate
```

Application migration files live in `migrations/orm/`. Startup never applies migrations. Keep applied migration identities and SQL stable; add forward migrations for schema changes. Use a disposable PostgreSQL database for local verification, not the normal application database.

The framework's migration history and application migrations use the coordinated history maintained by the installed version. Do not edit historical applied migrations or run schema-update/fresh operations against a real database.

The Super Admin is the single protected grant created during initial setup. Existing installations retain the same grant in `cms_administrators` with its historical `first-administrator` origin. Existing credentials and user IDs remain valid, and no data migration or repeat setup is required for this change.

When upgrading a project from the former framework package, update its existing TypeScript migration imports to `aonida/migrations`. Keep the migration filenames, classes and SQL unchanged. History matching uses the existing migration names and verifies legacy SQL hashes.
