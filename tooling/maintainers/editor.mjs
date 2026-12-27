// Probe built public entry points using the pinned TypeScript editor service.
import ts from 'typescript'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'

const file = resolve('packages/aonida/consumer-test/virtual-consumer.mts')
const source = `
import { Config, createApp, Model, Module } from 'aonida'
import { text } from 'aonida/fields'
import { createClient } from '@aonida/sdk'
const article = Model({ name: 'article', schema: { title: text({ required: true }) } })
const modelName = article.name
const required = article.fields[0]!.required
const extra = article.extend({ schema: { subtitle: text().trim().min(2).optional() } })
const feature = Module({ name: 'blog', models: [article], api: { list: () => ['article'] } })
const app = await createApp(Config({ modules: [feature], extensions: [extra] }))
const row = await app.api.create({ model: 'article', data: { title: 'Book' } })
row.subtitle
app.services.blog.list()
const client = createClient({ url: 'https://example.test' })
client.resolveRedirect('/home')
text({ requred: true })
`
const options = {
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  target: ts.ScriptTarget.ES2022,
  strict: true,
  skipLibCheck: true,
  types: ['node'],
}
const service = ts.createLanguageService({
  ...ts.sys,
  getCompilationSettings: () => options,
  getScriptFileNames: () => [file],
  getScriptVersion: () => '1',
  getScriptSnapshot(path) {
    const content = path === file ? source : ts.sys.readFile(path)
    return content === undefined ? undefined : ts.ScriptSnapshot.fromString(content)
  },
  getDefaultLibFileName: ts.getDefaultLibFilePath,
  useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
})
try {
  assert.deepEqual(service.getSyntacticDiagnostics(file), [])
  const diagnostics = service.getSemanticDiagnostics(file).map((d) => ({
    name: source.slice(d.start, d.start + d.length),
    message: ts.flattenDiagnosticMessageText(d.messageText, '\n'),
  }))
  assert.deepEqual(
    diagnostics.map((d) => d.name),
    ['requred'],
  )
  assert.match(diagnostics[0].message, /required/)
  for (const [prefix, expected] of [
    ['article.', ['extend', 'fields', 'name']],
    ['text().', ['trim', 'min', 'max', 'optional', 'nullish', 'nullable', 'refine', 'regex', 'inputSchema']],
    ['row.', ['title', 'subtitle']],
    ['app.services.', ['blog']],
    ['app.services.blog.', ['list']],
    ['client.', ['find', 'findOne', 'findById', 'single', 'count', 'query', 'resolveRedirect']],
    ['article.fields[0]!.', ['name', 'required', 'type']],
  ]) {
    const completions = service.getCompletionsAtPosition(
      file,
      source.indexOf(prefix) + prefix.length,
      {},
    )
    const offered = new Set(completions?.entries.map((item) => item.name))
    for (const name of expected) assert.ok(offered.has(name), 'Missing completion ' + prefix + name)
  }
  for (const [name, type] of [
    ['modelName', '"article"'],
    ['required', 'true'],
  ]) {
    const hover = service.getQuickInfoAtPosition(file, source.indexOf('const ' + name + ' =') + 6)
    assert.equal(ts.displayPartsToString(hover?.displayParts), 'const ' + name + ': ' + type)
  }
  console.log(ts.version, 'consumer completions, literal hovers and typo diagnostics verified')
} finally {
  service.dispose()
}
