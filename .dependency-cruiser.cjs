/** Architecture gate. Workspace packages resolve to source through tsconfig.architecture.json, so no build is needed. */
const packages = ['packages/create-aonida', 'packages/aonida', 'packages/modules', 'packages/sdk', 'packages/mcp', 'packages/cli', 'packages/api', 'packages/runtime', 'packages/dashboard', 'packages/providers/email/smtp', 'packages/providers/jobs/bullmq', 'packages/providers/storage/local', 'packages/providers/storage/sanity', 'packages/providers/translation/deepl', 'packages/providers/upload/cloudflare', 'apps/playground', 'apps/web', 'modules/example']
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const manifests = new Map(packages.map(directory => {
  const pkg = JSON.parse(readFileSync(join(__dirname, directory, 'package.json'), 'utf8'))
  return [pkg.name, { pkg, directory }]
}))

function requireAcyclicPackages() {
  const checked = new Set()
  function visit(name, ancestors) {
    if (ancestors.includes(name)) throw new Error(`Circular workspace dependency: ${[...ancestors, name].join(' → ')}`)
    if (checked.has(name)) return
    const { pkg, directory } = manifests.get(name)
    const installed = { ...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies }
    for (const dependency of Object.keys(installed)) {
      if (!manifests.has(dependency)) continue
      const target = manifests.get(dependency).directory
      if (directory.startsWith('packages/') && target.startsWith('apps/')) {
        throw new Error(`Framework package ${name} depends on application ${dependency}`)
      }
      visit(dependency, [...ancestors, name])
    }
    checked.add(name)
  }
  for (const name of manifests.keys()) visit(name, [])
}

requireAcyclicPackages()

module.exports = {
  forbidden: [
    {
      name: 'dashboard-no-server-environment',
      severity: 'error',
      from: { path: '^(packages/dashboard/src/|(?:apps/|starters/)[^/]+/(?:src/)?dashboard/)' },
      to: { path: '(?:^|/)(?:[^/]+\\.server\\.[cm]?[jt]sx?|aonida\\.config\\.[cm]?[jt]s)$' },
    },
    {
      name: 'sdk-independent',
      comment: 'The SDK owns the wire contract and transports it without runtime or package dependencies.',
      severity: 'error',
      from: { path: '^packages/sdk/src/' },
      to: { pathNot: '^packages/sdk/src/' },
    },
    {
      name: 'web-consumes-sdk',
      severity: 'error',
      from: { path: '^apps/web/src/' },
      to: { path: '^packages/(?!sdk/)' },
    },
    {
      name: 'playground-consumes-framework-exports',
      severity: 'error',
      from: { path: '^apps/playground/(?:aonida\\.config\\.ts|config\\.ts|dashboard/|models/)' },
      to: { path: '^packages/(?!aonida/|sdk/|dashboard/src/index\.ts|providers/email/smtp/src/index\.ts|runtime/src/ui/table\.ts|modules/native/content/rich-text/index\.ts|modules/native/media/(?:index|react|image-processing)\.[tj]sx?)' },
    },
    {
      name: 'backend-not-dashboard',
      comment: 'The backend, adapters and SDK never import the Dashboard application.',
      severity: 'error',
      from: { path: '^packages/runtime/src' },
      to: { path: '^packages/dashboard/' },
    },
    {
      name: 'dashboard-not-backend',
      comment: 'The Dashboard reaches the backend only through declared browser-safe @aonida/runtime entries.',
      severity: 'error',
      from: { path: '^packages/dashboard/src' },
      to: { path: '^(apps/|packages/runtime/src/(?!browser\\.ts$|dashboard-contract/))|^packages/modules/(?!native/(?:media/(?:index|react|image-processing)\\.|content/rich-text/(?:index|react)\\.))' },
    },
    {
      name: 'dashboard-one-primitive-foundation',
      comment: 'Dashboard and example extensions use Base UI and Tabler for first-party controls.',
      severity: 'error',
      from: { path: '^(packages/dashboard/src/|apps/playground/dashboard/)' },
      to: { path: '(?:^|node_modules/)(?:@medusajs/(?:ui|icons|ui-preset)(?:/|$)|@radix-ui/|radix-ui(?:/|$))' },
    },
    {
      name: 'dashboard-layers',
      comment: 'Dashboard layering: app composes modules; modules use core, layouts and components; core and components never import modules or app.',
      severity: 'error',
      from: { path: '^packages/dashboard/src/(core|components|layouts)/' },
      to: { path: '^packages/dashboard/src/(modules|app)/' },
    },
    {
      name: 'modules-not-app',
      severity: 'error',
      from: { path: '^packages/dashboard/src/modules/' },
      to: { path: '^packages/dashboard/src/app/' },
    },
    {
      name: 'dashboard-no-server-packages',
      comment: 'No database or authentication implementation in browser code.',
      severity: 'error',
      from: { path: '^(packages/dashboard/src|packages/runtime/src/browser\\.ts|packages/runtime/src/dashboard-contract)' },
      to: { dependencyTypes: ['npm', 'npm-dev', 'npm-peer', 'npm-optional', 'core'], path: '^(node:|fs$|path$|crypto$|stream$|better-auth|@better-auth|@mikro-orm|kysely|postgres$|pg$|hono|@modelcontextprotocol)|node_modules/(better-auth|@better-auth|@mikro-orm|kysely|postgres|pg|hono|@modelcontextprotocol)/' },
    },
    {
      name: 'core-not-adapters-or-apps',
      severity: 'error',
      from: { path: '^packages/runtime/src' },
      to: { path: '^(apps/|modules/)' },
    },
    {
      name: 'product-not-apps',
      comment: 'Reusable product code never imports an application.',
      severity: 'error',
      from: { path: '^(packages/runtime/src|packages/dashboard/src|packages/(aonida|modules|api|mcp|cli)/|modules/)' },
      to: { path: '^apps/' },
    },
    {
      name: 'execution-is-independent-of-native-capabilities',
      severity: 'error',
      from: { path: '^packages/runtime/src/execution/' },
      to: { path: '^packages/(modules|aonida|api|dashboard)/|^packages/runtime/src/(index\\.ts|postgres/)' },
    },
    {
      name: 'native-capabilities-do-not-import-composition',
      severity: 'error',
      from: { path: '^packages/modules/native/' },
      to: { path: '^packages/(aonida|api|dashboard)/|^packages/runtime/src/(index\\.ts|public\\.ts|internal-runtime\\.ts|postgres/index\\.ts)' },
    },
    {
      name: 'native-capability-relative-imports-stay-in-server-program',
      severity: 'error',
      from: { path: '^packages/modules/native/' },
      to: { pathNot: '^packages/(runtime/src/|modules/native/)', dependencyTypes: ['local'], dependencyTypesNot: ['aliased'] },
    },
    ...packages.map(directory => ({
      name: `no-private-imports-from-${directory.replace(/\W+/g, '-')}`,
      comment: 'Cross compilation boundaries through declared package entries.',
      from: { path: directory === 'packages/modules' ? '^packages/modules/(?!native/|.*\\.integration\\.test\\.ts$)' : `^${directory}/` },
      to: {
        pathNot: directory === 'packages/runtime' ? '^packages/(runtime/|modules/native/)' : `^${directory}/`,
        dependencyTypes: ['local'],
        dependencyTypesNot: ['aliased'],
      },
      severity: 'error',
    })),
    {
      name: 'no-undeclared-packages',
      comment: 'Every imported package must be declared by the importing workspace package.',
      severity: 'error',
      from: { pathNot: '^tooling/testing/postgres/support\\.ts$' },
      to: { dependencyTypes: ['npm-no-pkg', 'npm-unknown'] },
    },
    {
      name: 'no-undeclared-test-support-packages',
      comment: 'Shared PostgreSQL testing support may use Bun’s built-in SQL client; other imports must resolve.',
      severity: 'error',
      from: { path: '^tooling/testing/postgres/support\\.ts$' },
      to: { dependencyTypes: ['npm-no-pkg', 'npm-unknown'], pathNot: '^bun$' },
    },
    {
      name: 'imports-resolve',
      comment: 'Bun is a runtime built-in used by the private PostgreSQL test harness and is not published as a package.',
      severity: 'error',
      from: { pathNot: '^tooling/testing/postgres/support\\.ts$' },
      to: { couldNotResolve: true },
    },
  ],
  options: {
    tsConfig: { fileName: 'tsconfig.architecture.json' },
    tsPreCompilationDeps: true,
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '(node_modules|/dist/|/(?:\\.aonida|\\.tbd)/|\\.generated/|apps/medusa-reference|/data/)' },
    enhancedResolveOptions: { exportsFields: ['exports'], conditionNames: ['import', 'types', 'default'] },
  },
}
