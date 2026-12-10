# Project Configuration

`aonida.config.ts` configures the code-first application: PostgreSQL connection, models, modules, providers, and supported startup options. Runtime project configuration is a separate, portable representation of supported settings. It currently covers the runtime locale registry, default locale, and supported model locale policies.

The Runtime project API exposes `exportConfiguration`, `planConfiguration`, and `applyConfiguration`. Export reads current state; plan is read-only; apply treats its input as untrusted, revalidates the target and current state, and applies eligible changes transactionally. Omitted values are preserved. Locales are not deleted, and the dynamic `All` locale option is not persisted as a fixed list.

Use the CLI or authorized Management API to perform these operations. There is no automatic startup reconciliation, stored plan, or infrastructure provisioning.
