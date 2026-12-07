/** Architecture gate. Workspace packages resolve to source through tsconfig.architecture.json, so no build is needed. */
const packages = ['packages/cms', 'packages/sdk', 'packages/mcp', 'packages/cli', 'packages/http', 'packages/backend', 'packages/dashboard', 'packages/database-postgres', 'apps/playground', 'apps/web', 'modules/example']
module.exports = {
  forbidden: [
    {
      name: 'sdk-independent',
      comment: 'The SDK owns the wire contract and transports it without runtime or package dependencies.',
      severity: 'error',
      from: { path: '^packages/sdk/src/' },
      to: { pathNot: '^packages/sdk/src/' },
    },
    {
      name: 'backend-not-dashboard',
      comment: 'The backend, adapters and SDK never import the Dashboard application.',
      severity: 'error',
      from: { path: '^(packages/backend/src|packages/database-postgres/)' },
      to: { path: '^packages/dashboard/' },
    },
    {
      name: 'dashboard-not-backend',
      comment: 'The Dashboard reaches the backend only through declared browser-safe @klnap/cms entries.',
      severity: 'error',
      from: { path: '^packages/dashboard/src' },
      to: { path: '^(packages/database-postgres/|apps/)|^packages/backend/src/(?!browser\\.ts$|dashboard-contract/|media/(index|react|image-processing)\\.|rich-text/(index|react)\\.)' },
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
      from: { path: '^(packages/dashboard/src|packages/backend/src/browser\\.ts|packages/backend/src/dashboard-contract)' },
      to: { dependencyTypes: ['npm', 'npm-dev', 'npm-peer', 'npm-optional', 'core'], path: '^(node:|fs$|path$|crypto$|stream$|better-auth|@better-auth|@mikro-orm|kysely|postgres$|pg$|hono|@modelcontextprotocol)|node_modules/(better-auth|@better-auth|@mikro-orm|kysely|postgres|pg|hono|@modelcontextprotocol)/' },
    },
    {
      name: 'core-not-adapters-or-apps',
      severity: 'error',
      from: { path: '^packages/backend/src' },
      to: { path: '^(packages/database-postgres/|apps/|modules/)' },
    },
    {
      name: 'product-not-apps',
      comment: 'Reusable product code never imports an application.',
      severity: 'error',
      from: { path: '^(packages/backend/src|packages/dashboard/src|packages/database-postgres/|packages/(cms|http|mcp|cli)/|modules/)' },
      to: { path: '^apps/' },
    },
    ...packages.map(directory => ({
      name: `no-private-imports-from-${directory.replace(/\W+/g, '-')}`,
      comment: 'Import another workspace package through its package entry, never by relative path.',
      severity: 'error',
      from: { path: `^${directory}/` },
      to: { pathNot: `^${directory}/`, dependencyTypes: ['local'], dependencyTypesNot: ['aliased'] },
    })),
    {
      name: 'no-undeclared-packages',
      comment: 'Every imported package must be declared by the importing workspace package.',
      severity: 'error',
      from: {},
      to: { dependencyTypes: ['npm-no-pkg', 'npm-unknown'] },
    },
    {
      name: 'imports-resolve',
      severity: 'error',
      from: {},
      to: { couldNotResolve: true },
    },
  ],
  options: {
    tsConfig: { fileName: 'tsconfig.architecture.json' },
    tsPreCompilationDeps: true,
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '(node_modules|/dist/|\\.generated/|apps/medusa-reference|/data/)' },
    enhancedResolveOptions: { exportsFields: ['exports'], conditionNames: ['import', 'types', 'default'] },
  },
}
