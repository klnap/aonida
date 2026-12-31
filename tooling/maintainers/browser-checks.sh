#!/usr/bin/env bash
set -euo pipefail

validate_browser_report() {
  local report="$1"
  shift
  node - "$report" "$@" <<'NODE'
const fs = require('node:fs')
const path = require('node:path')
const report = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
const expected = process.argv.slice(3).map(file => path.basename(file))
const suites = report.testResults.filter(result => expected.some(name => result.name.endsWith(`/${name}`)))
const complete = expected.length > 0 && suites.length === expected.length &&
  expected.every(name => suites.filter(result => result.name.endsWith('/' + name)).length === 1) &&
  suites.every(result =>
  result.status === 'passed' && result.assertionResults.length > 0 &&
  result.assertionResults.every(assertion => assertion.status === 'passed'))
if (!complete || report.success !== true || report.numPendingTests !== 0 || report.numFailedTests !== 0) {
  console.error(`Browser suites failed or were skipped: expected ${expected.length}, passed ${suites.length}, tests ${report.numPassedTests ?? 0}, pending ${report.numPendingTests ?? 'unknown'}.`)
  process.exitCode = 1
} else {
  console.log(`Chromium browser suites passed: ${suites.length}, tests: ${report.numPassedTests}`)
}
NODE
}

if [[ "${1:-}" == --validate-report ]]; then
  shift
  validate_browser_report "$@"
  exit $?
fi

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$root"

temporary_root="${RUNNER_TEMP:-${TMPDIR:-/tmp}}"
work="$(mktemp -d "$temporary_root/aonida-browser-checks.XXXXXX")"
trap 'rm -rf -- "$work"' EXIT

docker info >/dev/null

chrome="${CHROME:-}"
if [[ -z "$chrome" ]]; then
  for candidate in google-chrome chromium chromium-browser; do
    if command -v "$candidate" >/dev/null 2>&1; then
      chrome="$(command -v "$candidate")"
      break
    fi
  done
fi
if [[ -z "$chrome" || ! -x "$chrome" ]]; then
  echo 'A Chromium executable is required. Set CHROME to its executable path.' >&2
  exit 1
fi
"$chrome" --version

test -f packages/aonida/dist/packages/aonida/src/application/dashboard-build.js
test -f apps/playground/app.config.ts
module_build="$root/apps/playground/.aonida/build/dashboard"
test -f "$module_build/index.html"
test -d "$module_build/_assets"

tools="$work/tools"
cp -R .github/clients "$tools"
(cd "$tools" && bun install --frozen-lockfile --ignore-scripts)
test -f "$tools/node_modules/playwright/package.json"

bun build packages/aonida/src/dashboard/components/testing/controls.jsx \
  --target browser --outfile "$work/controls.js"

build="$work/fixture-dashboard"
bun -e '
  import { buildDashboard } from "./packages/aonida/dist/packages/aonida/src/application/dashboard-build.js"
  import { discoverFeatures } from "./packages/aonida/dist/packages/aonida/src/application/feature-discovery.js"
  const root = process.cwd() + "/apps/playground"
  const features = await discoverFeatures({ root, source: root + "/app.config.ts", config: {} })
  await buildDashboard({}, process.cwd() + "/packages/aonida", process.argv[1], features)
' "$build"
test -f "$build/index.html"
test -d "$build/_assets"

export CHROME="$chrome"
export AONIDA_BROWSER_TOOLS="$tools"
export AONIDA_BROWSER_BUILD="$build"
export AONIDA_DASHBOARD_CHROMIUM="$chrome"
export AONIDA_DASHBOARD_PLAYWRIGHT_MODULE="$tools/node_modules/playwright/index.mjs"
export AONIDA_MODULE_BROWSER_BUILD="$module_build"

run_browser_suite() {
  local label="$1" report="$work/$1.json" log="$work/$1.log" status
  shift
  if AONIDA_TEST_SERVICES=postgres node_modules/.bin/vp test \
    --reporter=json --outputFile="$report" "$@" >"$log" 2>&1; then
    :
  else
    status=$?
    echo "Browser test command failed: $label" >&2
    if [[ -s "$report" ]]; then
      node - "$report" <<'NODE' >&2
const fs = require('node:fs')
const report = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
const concise = value => String(value ?? '').replace(/\s+/g, ' ').slice(0, 240)
for (const suite of report.testResults ?? []) {
  const failed = (suite.assertionResults ?? []).filter(assertion => assertion.status !== 'passed')
  if (suite.status !== 'passed' || failed.length) {
    console.error(suite.name.split('/').at(-1) + ': ' + concise(suite.message || suite.status))
    for (const assertion of failed)
      console.error(`  ${assertion.title}: ${concise((assertion.failureMessages ?? [])[0] ?? assertion.status)}`)
  }
}
NODE
    else
      tail -n 20 "$log" >&2
    fi
    return "$status"
  fi
  validate_browser_report "$report" "$@"
}

# Run all independent journeys for one diagnostic report. Preserve any failure.
failed=0
run_browser_suite browser \
  packages/aonida/postgres-test/dashboard-fields.test.mjs \
  packages/aonida/postgres-test/search-palette.test.mjs \
  packages/aonida/postgres-test/tag-picker.test.mjs \
  packages/aonida/postgres-test/reviewed-import-browser.test.mjs \
  packages/aonida/postgres-test/module-navigation.test.mjs || failed=1

bun run --filter @aonida/playground dashboard:regression || failed=1
bun run --filter @aonida/playground dashboard:regression --editorial || failed=1
node tooling/maintainers/controls.mjs "$tools" "$work/controls.js" || failed=1
exit "$failed"
