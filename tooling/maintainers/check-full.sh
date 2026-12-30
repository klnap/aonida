#!/usr/bin/env bash
# Explicit local integration rehearsal. Never called by the focused planner.
set -euo pipefail
: "${MAILPIT_SMTP_PORT:?Supply a disposable Mailpit SMTP port}"
: "${MAILPIT_API_URL:?Supply a disposable Mailpit API URL}"
export MAILPIT_SMTP_HOST=127.0.0.1 AONIDA_REQUIRE_MAILPIT=1
docker info >/dev/null
bun run check:integration-audit
bun run check:ci
bunx nx run-many -t lint --parallel=2
node tooling/testing/run-services.mjs postgres bun apps/playground/scripts/schema-check.ts
bun run test:migrations
bun run --filter @aonida/modules test:integration
bun run --filter aonida test:postgres
bun run --filter @aonida/jobs-bullmq test
bun run test:runtime
bun run --filter @aonida/cloudflare-upload test
bash tooling/maintainers/browser-checks.sh
clients=$(mktemp -d)
trap 'rm -rf "$clients"' EXIT
cp -R .github/clients/. "$clients/"
(cd "$clients" && bun install --frozen-lockfile --ignore-scripts)
PATH="$clients/node_modules/.bin:$PATH" bun run test:consumer
