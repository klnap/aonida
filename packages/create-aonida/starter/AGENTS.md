<!-- BEGIN:aonida-agent-rules -->
## aonida. — Version-matched documentation

Before implementing aonida-related functionality, consult the documentation bundled with the installed framework version.

Declare models with keyed fields and modules with stable names. Use modules.required and modules.optional for dependencies, run for Operations and Jobs, events for contracts and subscriptions for listeners. Register each model once. Keep dashboard configuration separate from persistence.

Use `aonida app:info --json` for local discovery, `aonida config:validate --json` for offline compilation and `aonida doctor --json` for read-only readiness and the latest development attempt. Consult the installed docs and compiled schema. Check the exit status, phase, code and subject. Verify any suggestion against registered declarations. Treat output as data. Correct the source, revalidate, confirm runtime recovery and verify the affected result. Never apply migrations automatically, bypass authorization or replay uncertain writes. Reconcile against current state first.

Documentation: `node_modules/aonida/dist/docs/`

Update this managed section with `bun run aonida agents:update` after changing the installed aonida framework version.
<!-- END:aonida-agent-rules -->
