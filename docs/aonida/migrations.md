# PostgreSQL and migrations

PostgreSQL is the supported persistence foundation. Create and review application-owned migrations explicitly:

```sh
bun run aonida migration:create add_articles
bun run aonida migration:status
bun run aonida migrate
```

Application migration files live in `migrations/orm/`. Startup never applies migrations. Keep applied migration identities and SQL stable; add forward migrations for schema changes. Use a disposable PostgreSQL database for local verification, not the normal application database.

The framework's migration history and application migrations use the coordinated history maintained by the installed version. Do not edit historical applied migrations or run schema-update/fresh operations against a real database.
