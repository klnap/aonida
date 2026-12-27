# Progressive modularization

Start with models. Group them when they share behavior. Publish a migration history when a package needs its own release cycle. Each decision can happen separately.

| Term | Example | What stays stable |
| --- | --- | --- |
| Model | `product` | Public name used in API calls, permissions and references |
| Document | An individual blue mug | Full ID, locales, versions and links |
| Entity | A reservation maintained by package SQL | Internal persistence contract, with no automatic document API |
| Storage identity | `public.product` | Physical tables and their companion objects |
| Module ownership | `catalog` | Where the code and contributions are registered |
| Migration ownership | `application` or `module:catalog` | Which immutable history maintains that storage |

## Example usage

### Start with an application

Set `DATABASE_URL` to a disposable development database. In `models.ts` define two collections. This example uses one value across locales.

```ts
import { Model } from 'aonida'
import { text } from 'aonida/fields'

export const product = Model({
  name: 'product', localization: 'none', schema: { title: text({ required: false }) },
})
export const category = Model({
  name: 'category', localization: 'none', schema: { title: text({ required: false }) },
})
```

In `app.config.ts` register the models.

```ts
import { Config } from 'aonida'
import { product, category } from './models'

export default Config({ models: [product, category] })
```

Install framework prerequisites, generate the initial migration, review its SQL and then apply it. Commit the migration with your code.

```sh
aonida migrate
aonida migration:create add_products
aonida migrate
aonida models:inspect product --storage
```

Finish protected project setup and select a locale. In an authenticated server handler with permission to create and read both models, save some content.

```ts
const identity = await app.run(({ auth }) => auth.authenticate(request))
if (identity.status !== 'ok') throw new Error('Sign in first')
const options = { actor: identity.actor }
await app.api.create({ model: 'category', data: { title: 'Kitchen' } }, options)
const mug = await app.api.create({ model: 'product', data: { title: 'Blue mug' } }, options)
const page = await app.api.find({ model: 'product' }, options)
```

Record the ID of the mug. Check the same ID and title after each move.

### Extract code

Create `catalog.ts` and remove both models from the root registration.

```ts
import { Module } from 'aonida'
import { product, category } from './models'

export const catalog = Module({ name: 'catalog', models: [product, category] })
```

```ts
import { Config } from 'aonida'
import { catalog } from './catalog'

export default Config({ modules: [catalog] })
```

Run `aonida migration:create check_catalog`. Expect no file. Run `aonida models:inspect product --database --json` and check for application ownership and compatible storage. The default table remains `product`. A new model can set `tableName: 'catalog_products'` to choose that exact physical name. Changing it later needs a reviewed rename including companion objects.

Export the same module from a workspace or npm package with Aonida as a peer dependency. Replace the import with `import { catalog } from '@acme/catalog'`. Repeat the checks. Moving models back to the root or between modules works the same way. Update service dependencies and permissions where relevant. Register each model once. Add a field while the application owns it with `aonida migration:create add_sku` and review the application diff.

The PostgreSQL package migration test exercises this transition with populated content. It creates a related article, publishes one version, keeps a newer draft and revisions, then reopens the database with a local module and the packed package import. The consumer logs in as an invited reader with explicit read and publication grants. It verifies the draft, published content, relation and revisions, plus a denied update, through the public App API. The test also checks application storage ownership and an empty migration diff at both module stages. Use the same evidence when moving a populated model.

### Distribute independent migrations

For new private inventory storage, declare a separate module. Keep its explicit physical names stable. Only SQL and services within your package need to know about this entity.

```ts
import { Module } from 'aonida'
export const inventory = Module({
  name: 'inventory',
  migrations: new URL('./migrations/', import.meta.url),
})
```

For example, ship `migrations/orm/Migration20261221000000_reservations.ts` during development.

```ts
import { Migration } from 'aonida/migrations'
export class Migration20261221000000_reservations extends Migration {
  override up() {
    this.addSql('CREATE TABLE public.inventory_reservations (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, sku text NOT NULL)')
  }
}
```

For model-backed packages, generate SQL in the source workspace against a clean development database with framework prerequisites installed. Give `catalog` the same URL option in its own package, create the migrations directory and run `aonida migration:create initial --module catalog`. Review and test both fresh installation and upgrades. Build the migration classes as separate ESM files next to the compiled module, preserving basenames. Include only one of .ts or .js for each migration. Keep the framework external to the bundle. Test the packed artifact before distribution.

A new consumer registers the module and runs `aonida migrate`. Consumers of a module with previously application-owned tables must first follow adoption below. A string such as `migrations: 'owners/catalog'` continues to resolve under the application's migration folder.

### Adopt existing storage

Use adoption only when transferring responsibility. Keep all existing application migrations. The package author prepares a baseline for the **first** migration. Before applying that migration anywhere, include a reviewed `async adopt()` alongside `up()`. It must verify or perform the required data transformations for existing records. For example, if the package requires nonblank product titles, a check can abort adoption without changing any record.

```ts
async adopt() {
  this.addSql(`DO $$ BEGIN
    IF EXISTS (SELECT FROM public.product WHERE title IS NULL OR btrim(title) = '') THEN
      RAISE EXCEPTION 'Resolve empty product titles before adoption';
    END IF;
  END $$`)
}
```

Apply the first package migration on an isolated clean reference installation with the intended role and grants. Capture the reference from that installation.

```sh
aonida migration:adopt catalog --baseline --json > migrations/baseline.json
```

Place the resulting file in the package migration directory, beside `orm/`. Review and ship it unchanged. It records model and table identities, the initial migration, owned objects and a catalog fingerprint. It cannot prove the history of the values in those tables. Use an application forward migration for necessary data preparation and resolve differences in constraints, indexes, views, trigger definitions, privileges or dependencies first.

On a restored copy of the existing application, stop workers, register the new package version and run the following commands from a writable application checkout.

```sh
aonida migration:adopt catalog --dry-run
aonida migration:adopt catalog
aonida migrate
aonida migration:status --module catalog --json
aonida models:audit --json
```

The dry run verifies storage and history without running the transformation. Apply writes `migrations/adoptions/catalog.json` in the application and verifies again inside the locked transfer. The ordinary migrator records the reviewed adoption. Commit the artifact with the application and prove a complete replay on an empty database. A new application without this artifact runs the package's original `up()`. An existing application's replay first reconstructs its old storage and runs the pinned adoption instead of creating duplicate tables. Later package migrations execute normally. Do not edit the initial migration to retrofit an adoption method after release.

### Upgrade, pause and recover

Package authors add reviewed files with `aonida migration:create add_stock --module catalog`. Consumers update the dependency and lockfile, inspect status, run `aonida migrate` and verify readiness. For a configurable module factory, pass `enabled: false` through to `Module()`. Drain existing processes before disabling. Active contributions disappear. Retained tables and histories survive disabling and removal. Re-enable with the same identity, dependencies and complete history. Recheck permissions before restoring traffic.

If adoption fails, keep the transition file and inspect both histories. Correct the data or deployment on an isolated copy and retry the same transition. Repeating a completed adoption leaves it in place. Never insert migration rows by hand. For installation upgrades and interrupted independent histories, follow [PostgreSQL and migrations](migrations.md).

## Example Usage — optional package integration

For a warehouse that can operate independently of orders, use [two public facades and an optional integration module](external-modules.md#one-package-with-separate-entry-points). Give each independent history its own directory. Keep an additive field extension in the target owner's reviewed schema, with explicit model consent through `allowExtensions`. Use a separate related model when the two packages must migrate or deactivate independently.
