/** Runtime-only architecture checks. Type-only imports are compiled away, so this graph is what actually executes. */
module.exports = {
  forbidden: [
    {
      name: 'no-runtime-cycles',
      comment: 'Runtime import cycles hide ownership. The one exception is nested media editing: the media editor opens the asset picker, whose inspector lazily loads the editor again through import(). Cycles through that lazy boundary are accepted.',
      severity: 'error',
      from: {},
      to: { circular: true, viaNot: '^packages/dashboard/src/modules/media/media-editor\\.tsx$' },
    },
    {
      name: 'browser-entry-stays-browser-safe',
      comment: 'Everything reachable from the browser entries must avoid Node built-ins.',
      severity: 'error',
      scope: 'module',
      from: { path: '^packages/backend/src/(browser\\.ts|dashboard-contract/index\\.ts)$' },
      to: { path: '^(node:|fs$|path$|crypto$|stream$|os$|child_process$|http$|net$|zlib$|worker_threads$)', reachable: true },
    },
  ],
  options: {
    tsConfig: { fileName: 'tsconfig.architecture.json' },
    tsPreCompilationDeps: false,
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '(node_modules|/dist/|\\.generated/|apps/medusa-reference|/data/)' },
    enhancedResolveOptions: { exportsFields: ['exports'], conditionNames: ['import', 'types', 'default'] },
  },
}
