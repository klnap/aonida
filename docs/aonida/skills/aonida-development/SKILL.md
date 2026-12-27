---
name: aonida-development
description: Build or debug an application with the installed Aonida package, including model, provider, migration and typed SDK changes. Excludes editorial operations and framework maintenance.
---

# Develop an Aonida application

Follow the application's instructions. Locate the direct `aonida` dependency from the application workspace. Use its [guide index](../../index.md), manifest exports and declarations for this version. Never import implementation files. Reading the guides does not execute application code. Only run the project-local CLI in a trusted project.

Use the same boundaries for framework and application modules. Export a default `Module()` from `module.ts`. Put standalone functions and private helpers together under `services/` and register only intended facade methods in `services`. Choose subfolders and file sizes by responsibility. Avoid auto-discovery and empty folders. Consume peer contracts through public entry points and call declared dependencies with `module.get()`. Protect operations explicitly.

1. Inspect `app.config.ts` and the owning module. For [models and providers](../../models-modules-providers.md), register contributions explicitly with `Config`, `Model` and `Module` from `aonida`. Import factories from `aonida/fields` and use keyed fields. Check relationship targets and localization scope. For [access](../../authorization-publication.md), check server policy and public model and field exposure separately.
2. Run `bun run aonida config:validate --json` then `bun run aonida app:info --json`. On failure inspect the exit code, phase and [diagnostic](../../cli-and-diagnostics.md). Verify suggested names against declarations. Keep credentials and records out of reports.
3. For storage changes follow [migration review](../../migrations.md) on an isolated database. Inspect status and generated SQL. Never apply automatically. If state is uncertain, reconcile history before retrying.
4. For [SDK changes](../../interfaces.md) regenerate the schema and type-check actual queries, including rejected private selections. Run relevant [application tests](../../testing.md) and check readiness with `bun run aonida doctor --json` against configured test services. Distinguish unavailable services from invalid declarations.

Report verified outcomes and remaining checks. No editorial credentials, content mutations or publishing authority are required.

## Model editing

Use native Zod callbacks and TanStack Form field metadata. For browser rules use `models/<model-id>.rules.ts`, a type-only schema import and `satisfies FieldRules<typeof schema>`. Attach the rules with `withRules` on the server. Keep server dependencies outside this public graph. See [Dashboard forms](../../forms.md#shared-field-rules).
