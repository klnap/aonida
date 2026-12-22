/** Runtime-only architecture checks. Type-only imports are compiled away, so this graph is what actually executes. */
const { readdirSync } = require('node:fs')
const imports = require('./tooling/maintainers/native-imports.json')

// Each exception names both endpoints. New files get no exceptions. See the migration
// owners in docs/architecture/native-module-boundaries.md before retiring an edge.
function nativeRules(owner, allowed = '', server = false) {
  const prefix = owner + '/'
  const edges = Object.entries(imports).filter(([file]) =>
    file.startsWith(prefix) && !(server && file.startsWith(prefix + 'dashboard/')))
  const exact = paths => paths.map(path => path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  const forbid = (id, from, exceptions) => ({
    name: 'native-imports-' + id.replace(/\//g, '-'),
    severity: 'error',
    from: { path: '^packages/' + from, pathNot: '\\.(?:test|spec)\\.' },
    to: { path: '^packages/modules/(?!browser\\.ts$' + allowed + exceptions + ')' },
  })
  const previous = exact(edges.map(([file]) => file.slice(prefix.length)))
  const remaining = prefix + (server ? '(?!dashboard/)' : '') + (previous ? '(?!(?:' + previous + ')$)' : '')
  return [
    forbid(owner, remaining, ''),
    ...edges.map(([file, targets]) => forbid(file.replace(/\W/g, '-'), exact([file]) + '$', '|(?:' + exact(targets) + ')$')),
  ]
}

module.exports = {
  forbidden: [
    ...['application', 'models', 'dashboard', 'api', 'execution', 'database'].flatMap(area => nativeRules('aonida/src/' + area)),
    ...readdirSync(__dirname + '/packages/modules', { withFileTypes: true })
      .filter(entry => entry.isDirectory() && !['dist', 'coverage', 'node_modules'].includes(entry.name) && /^[a-z][a-z0-9-]*$/.test(entry.name))
      .flatMap(({ name }) => [
        ...nativeRules('modules/' + name, '|' + name + '/', true),
        ...nativeRules('modules/' + name + '/dashboard', '|' + name + '/dashboard/'),
      ]),
    {
      name: 'no-runtime-cycles',
      comment: 'Runtime import cycles hide ownership and interfere with independently loadable features.',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'browser-entry-stays-browser-safe',
      comment: 'Everything reachable from the browser entries must avoid Node built-ins.',
      severity: 'error',
      scope: 'module',
      from: { path: '^packages/(?:aonida/src/(?:(?:browser|ui|icons)\\.ts|contracts/dashboard/index\\.ts|dashboard/index\\.ts)|modules/[^/]+/dashboard/index\\.tsx)$' },
      to: { path: '^(node:|fs$|path$|crypto$|stream$|os$|child_process$|http$|net$|zlib$|worker_threads$)', reachable: true },
    },
  ],
  options: {
    tsConfig: { fileName: 'tsconfig.architecture.json' },
    tsPreCompilationDeps: false,
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '(node_modules|/dist/|/(?:\\.aonida|\\.tbd)/|\\.generated/|apps/medusa-reference|/data/)' },
    enhancedResolveOptions: { exportsFields: ['exports'], conditionNames: ['import', 'types', 'default'] },
  },
}
