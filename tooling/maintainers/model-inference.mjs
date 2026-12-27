import assert from 'node:assert/strict'
import ts from 'typescript'

// Minimal reproduction of the boundary between two generic function calls.
// Both callbacks access a field declared below them.
const file = 'example.ts'
const src = `
declare function Model<S>(x: { schema: S }): S
declare function slug<D extends object>(o: { computed: (ctx: { data: D }) => unknown }): string
declare function relationship<D extends object>(o: { validate: (ctx: { data: D }) => unknown }): string
const fields = Model({ schema: {
  slug: slug({ computed: ({ data }) => data.title }),
  reviewer: relationship({ validate: ({ data }) => data.author }),
  title: '', author: '',
} })
declare function bind<S>(fields: S, rules: { [K in keyof S]?: (ctx: { data: Partial<S> }) => unknown }): S
bind(fields, { slug: ({ data }) => data.title, reviewer: ({ data }) => data.author })
`
const service = ts.createLanguageService({
  ...ts.sys,
  getCompilationSettings: () => ({ strict: true, types: [] }),
  getScriptFileNames: () => [file],
  getScriptVersion: () => '0',
  getScriptSnapshot(path) {
    const source = path === file ? src : ts.sys.readFile(path)
    if (source !== undefined) return ts.ScriptSnapshot.fromString(source)
  },
  getDefaultLibFileName: ts.getDefaultLibFilePath,
  useCaseSensitiveFileNames: () => true,
})
const entries = [...src.matchAll(/data\./g)].map(hit =>
  service.getCompletionsAtPosition(file, hit.index + 5, {})?.entries.map(x => x.name).sort() ?? [])
const diagnostics = service.getSemanticDiagnostics(file).map(x => x.code)
service.dispose()
console.log(ts.version, { entries, diagnostics })
const keys = ['author', 'reviewer', 'slug', 'title']
assert.deepEqual(entries, [[], [], keys, keys])
assert.deepEqual(diagnostics, [2339, 2339])
