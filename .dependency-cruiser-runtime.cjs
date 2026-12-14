/** Runtime-only architecture checks. Type-only imports are compiled away, so this graph is what actually executes. */
module.exports = {
  forbidden: [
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
