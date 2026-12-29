/** Architecture gate. Workspace packages resolve to source through tsconfig.architecture.json, so no build is needed. */
const { globSync, readFileSync, readdirSync } = require('node:fs')
const { dirname, join } = require('node:path')
const { workspaces } = require('./package.json')
const packages = globSync(workspaces.map(pattern => pattern + '/package.json'), { cwd: __dirname })
  .map(file => dirname(file).replaceAll('\\', '/'))
  .sort()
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
      if (name === '@aonida/sdk') throw new Error(`SDK depends on workspace package ${dependency}`)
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
      name: 'production-not-test-support',
      comment: 'Move reusable code to a production module. Test fixtures and harnesses must stay outside the distribution.',
      severity: 'error',
      from: { path: '^packages/', pathNot: '(?:^|/)(?:test|tests|postgres-test)/|\\.(?:test|spec|type-test)\\.' },
      to: { path: '^(?:tooling/testing/|packages/.*(?:/(?:test|tests|postgres-test)/|\\.(?:test|spec|type-test)\\.))' },
    },
    {
      name: 'dashboard-no-server-environment',
      severity: 'error',
      from: { path: '^(packages/(?:aonida/src/dashboard/|modules/[^/]+/dashboard/)|(?:apps/|starters/|examples/)[^/]+/(?:src/)?dashboard/)' },
      to: { path: '(?:^|/)(?:[^/]+\\.server\\.[cm]?[jt]sx?|(?:app|aonida)\\.config\\.[cm]?[jt]s)$' },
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
      from: { path: '^apps/playground/(?:(?:app|aonida)\\.config\\.ts|config\\.ts|dashboard/|models/)' },
      to: { path: '^packages/(?!aonida/|sdk/|providers/email/smtp/src/index\.ts|modules/content/ui/public-table\.ts|modules/content/rich-text/index\.ts|modules/media/(?:index|react|image-processing)\.[tj]sx?)' },
    },
    {
      name: 'backend-not-dashboard',
      comment: 'The backend, adapters and SDK never import the Dashboard application.',
      severity: 'error',
      from: { path: '^packages/(?:aonida/src/(?!dashboard/|ui\\.ts$)|modules/[^/]+/(?!dashboard/)|providers/|sdk/|mcp/|cli/)' },
      to: { path: '^packages/(?:aonida/src/dashboard/|modules/[^/]+/dashboard/)' },
    },
    {
      name: 'dashboard-not-backend',
      comment: 'The Dashboard reaches the backend only through declared browser-safe aonida entries.',
      severity: 'error',
      from: { path: '^packages/aonida/src/dashboard' },
      to: { path: '^apps/|^packages/aonida/src/(?!dashboard/|contracts/dashboard/|icons\\.ts$|models/(?:i18n|identity|types)\\.ts$|errors\\.ts$)|^packages/modules/(?![^/]+/dashboard/|browser\\.ts$|media/(?:index\\.ts$|ui/))' },
    },
    {
      name: 'dashboard-one-primitive-foundation',
      comment: 'Dashboard surfaces use owned Base UI components and selective React Aria interactions.',
      severity: 'error',
      from: { path: '^(packages/(?:aonida/src/(?:dashboard/|ui\\.ts$)|modules/[^/]+/dashboard/)|apps/playground/(?:dashboard/|modules/))' },
      to: { path: '(?:^|node_modules/)(?:@medusajs/(?:ui|dashboard)(?:/|$)|@radix-ui/|radix-ui(?:/|$)|@tabler/icons-react|lucide-react|class-variance-authority)' },
    },
    {
      name: 'dashboard-icons-through-framework',
      severity: 'error',
      from: { path: '^(packages/(?:aonida/src/(?:dashboard/|ui\\.ts$)|modules/[^/]+/dashboard/)|apps/playground/(?:dashboard/|modules/))' },
      to: { path: '(?:^|node_modules/)@medusajs/icons(?:/|$)' },
    },
    {
      name: 'dashboard-layers',
      comment: 'Dashboard infrastructure and module views may share primitives without depending on the app or its barrel.',
      severity: 'error',
      from: { path: '^packages/(?:aonida/src/dashboard/(?:api|components|extensions|hooks|layouts|navigation|workspace)/|modules/[^/]+/dashboard/)' },
      to: { path: '^packages/aonida/src/dashboard/(?:app/|index\\.ts$)' },
    },
    {
      name: 'modules-not-app',
      severity: 'error',
      from: { path: '^packages/aonida/src/dashboard/models/' },
      to: { path: '^packages/aonida/src/dashboard/app/' },
    },
    {
      name: 'dashboard-no-server-packages',
      comment: 'No database or authentication implementation in browser code.',
      severity: 'error',
      from: { path: '^packages/(?:aonida/src/(?:dashboard|models|contracts)/|modules/[^/]+/dashboard/)' },
      to: { dependencyTypes: ['npm', 'npm-dev', 'npm-peer', 'npm-optional', 'core'], path: '^(node:|fs$|path$|crypto$|stream$|better-auth|@better-auth|@mikro-orm|kysely|postgres$|pg$|hono|@modelcontextprotocol)|node_modules/(better-auth|@better-auth|@mikro-orm|kysely|postgres|pg|hono|@modelcontextprotocol)/' },
    },
    {
      name: 'runtime-not-adapters-or-apps',
      severity: 'error',
      from: { path: '^packages/aonida/src/(?:database/(?:types|postgres/orm/|postgres/migrations)|execution/(?:scope|transaction|health)\.ts|models/)' },
      to: { path: '^apps/' },
    },
    {
      name: 'product-not-apps',
      comment: 'Reusable product code never imports an application or consumer example.',
      severity: 'error',
      from: {
        path: '^(packages/(aonida|modules|mcp|cli|providers)/|modules/)',
        pathNot: '^packages/aonida/postgres-test/testing/management\\.mjs$',
      },
      to: { path: '^(apps|examples)/' },
    },
    {
      name: 'test-fixtures-do-not-import-applications',
      comment: 'The PostgreSQL management fixture may import only the category model it exercises.',
      severity: 'error',
      from: { path: '^packages/aonida/postgres-test/testing/management\\.mjs$' },
      to: { path: '^(apps|examples)/', pathNot: '^apps/playground/models/categories\\.ts$' },
    },
    {
      name: 'providers-independent-of-dashboard-and-domain-storage',
      severity: 'error',
      from: { path: '^packages/providers/' },
      to: { path: '^packages/(?:aonida/src/dashboard/|modules/[^/]+/(?:dashboard|postgres)/)' },
    },
    {
      name: 'execution-is-independent-of-native-capabilities',
      severity: 'error',
      from: { path: '^packages/aonida/src/execution/(?:scope|transaction|health)\\.ts$' },
      to: { path: '^packages/modules/' },
    },
    {
      name: 'native-capabilities-do-not-import-composition',
      severity: 'error',
      from: { path: '^packages/modules/[^/]+/(?!dashboard/)' },
      to: { path: '^packages/aonida/src/(api/|execution/runtime\\.ts|public\\.ts|internal-runtime\\.ts|database/postgres/index\\.ts|dashboard/)' },
    },
    {
      name: 'native-capability-relative-imports-stay-in-server-program',
      severity: 'error',
      from: { path: '^packages/modules/(?!.*\\.(?:test|integration)\\.)' },
      to: { pathNot: '^packages/(runtime/src/|modules/|aonida/src/(?:errors\\.ts|models/(?:types|schema|i18n)\\.ts|database/(?:types|index)\\.ts|database/postgres/(?:index|types|filter-condition|orm/sql)\\.ts))', dependencyTypes: ['local'], dependencyTypesNot: ['aliased'] },
    },
    ...readdirSync(join(__dirname, 'packages/modules'), { withFileTypes: true })
      .filter(entry => entry.isDirectory() && /^[a-z][a-z-]*$/.test(entry.name))
      .map(({ name }) => ({
        name: `private-postgres-${name}`,
        severity: 'error',
        from: { path: `^packages/modules/(?!${name}/)` },
        to: { path: `^packages/modules/${name}(?=/).*/postgres/` },
      })),
    ...packages.map(directory => ({
      name: `no-private-imports-from-${directory.replace(/\W+/g, '-')}`,
      comment: 'Cross compilation boundaries through declared package entries.',
      from: {
        path: directory === 'packages/modules' ? '^packages/modules/(?!.*\\.(?:test|integration)\\.)' : `^${directory}/`,
        ...(directory === 'packages/aonida' ? { pathNot: '^packages/aonida/postgres-test/testing/management\\.mjs$' } : {}),
      },
      to: {
        pathNot: directory === 'packages/aonida'
          ? '^packages/(aonida/|modules/|providers/media/processing/)'
          : directory === 'packages/modules'
            ? '^packages/(modules/|aonida/src/(?:errors\\.ts|models/(?:types|schema|i18n)\\.ts|database/(?:types|index)\\.ts|database/postgres/(?:index|types|filter-condition|orm/sql)\\.ts))'
            : `^${directory}/`,
        dependencyTypes: ['local'],
        dependencyTypesNot: ['aliased'],
      },
      severity: 'error',
    })),
    {
      name: 'test-management-fixture-imports-stay-inside-approved-boundaries',
      comment: 'The PostgreSQL management fixture can use its explicit Playground model and PostgreSQL test harness.',
      severity: 'error',
      from: { path: '^packages/aonida/postgres-test/testing/management\\.mjs$' },
      to: {
        pathNot: '^(packages/(aonida/|modules/|providers/media/processing/)|apps/playground/models/categories\\.ts$|tooling/testing/postgres/support\\.ts$)',
        dependencyTypes: ['local'],
        dependencyTypesNot: ['aliased'],
      },
    },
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
