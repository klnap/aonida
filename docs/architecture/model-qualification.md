# Model system qualification

26 December 2026 · Active main checkout at `758173498a389ec5d07da2c9d0ef5b72f1b55674` with local edits. **Release blocked.** See the [engineering decisions](model-system.md) and [consumer guide](../aonida/model-system.md).

## Recovery

Git reported 396 changed or untracked paths at intake. The commit used collection and singleton factories. The working tree already had a partially converted keyed Model API, FieldRules, browser reactivity, Auth-owned external declarations, timing changes and an untracked Playground migration. Those files were the starting point. Existing pair tables, model IDs, field paths, external Auth storage, action and record policy checks, migration history and module hooks remain compatibility boundaries. The brief's alternative spellings and requested guarantees are proposals until demonstrated by the implementation. Older release reports predate this change.

The initial source run failed to import 16 suites without built dependencies. The first package build hit an obsolete TanStack Form metadata access in Auth Dashboard. After building dependencies the focused model run had 88 passes and 42 failures. These are working-tree observations, not a clean commit benchmark. The live configuration and generated artifacts must be rebuilt together.

The run used Linux, Bun 1.4.4, Node 24.22.3, TypeScript 5.9.3, Zod 4.6.7, TanStack React Form 1.33.6, MikroORM PostgreSQL 7.2.13 and a disposable PostgreSQL 18.7 server. Node 26 qualification remains open. Browser automation used a local Chromium headless shell. No production connection, package publication or deployment was used.

## Reproduction

Run at repository root after installing the locked workspace. Build before invoking consumers. The local package consumer uses a temporary registry and installs third-party dependencies. The model-only archive check extracts the tarball separately and links installed third-party dependencies. It cannot replace the install test.

```sh
bun run build:packages
bun run check:agents
bun run check:architecture
bun run check:exports
bun run --filter @aonida/playground typecheck
node tooling/maintainers/editor.mjs
node tooling/maintainers/model-inference.mjs
node tooling/maintainers/model-editor.mjs
bun tooling/maintainers/model-inventory.mjs
bun tooling/maintainers/model-package.mjs
bun run test:consumer bun
bun tooling/maintainers/model-benchmark.mjs
node_modules/.bin/tsc --target es2022 --strict --module nodenext --skipLibCheck --noEmit --exactOptionalPropertyTypes --noUncheckedIndexedAccess packages/aonida/src/models/declarations.type-test.ts
node_modules/.bin/vp test --maxWorkers=1 packages/aonida/src/models packages/aonida/src/model-inspection.test.ts packages/aonida/src/field-inventory.test.mjs packages/aonida/src/dashboard/models tooling/maintainers/migrate-models.test.mjs
```

For the following Bash command, set `AONIDA_TEST_POSTGRES_ADMIN_URL` to an isolated local server where the harness can create and drop disposable databases. Unset `DATABASE_URL`. The tests run serially across files. The race tests open separate database connections.

```bash
node_modules/.bin/vp test --maxWorkers=1 --testTimeout=30000 packages/aonida/postgres-test/{auth-services.test.ts,package-migrations.test.ts,reference-concurrency.test.ts,outbox.test.ts,portable-indexes.test.ts,native-workflows.test.ts,model-system.test.mjs,advisory-fields.test.mjs,document-hook-rollback.test.mjs,group-validation.test.mjs,lifecycle-actions.test.mjs,singleton-editing.test.mjs,computed-access.test.mjs,revision-privacy.test.mjs,field-indexes.test.mjs,association-fields.test.mjs,reference-pairs.test.ts,lifecycle-options.test.ts,model-reactivity.test.mjs}
```

For the browser run use a separate empty database named `aonida_verification_` followed by twelve hexadecimal characters. Set `DATABASE_URL` to that database and `AONIDA_VERIFICATION_DATABASE=1`. From `apps/playground` run `bun ../../packages/aonida/dist/packages/aonida/src/cli.js migrate` and then start the same CLI with `dev`, `PORT=45783`, `DASHBOARD_PORT=45783` and `AONIDA_PLAYGROUND_SETUP=1`. Supply a disposable editor password through `AONIDA_FIXTURE_PASSWORD`. Set `CHROME` to the local Chromium executable if required. From the repository root run the following command with a directory containing an installed Playwright package.

```sh
node tooling/maintainers/model-playground.mjs "$PLAYWRIGHT_PROJECT" 45783 --disposable
```

The test creates data and expects an uninitialized site-settings singleton. It restricts browser traffic to the loopback origin. Delete the fixture environment after the run.

