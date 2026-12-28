import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import ts from 'typescript'

if (!process.argv[2]) {
  for (const kind of ['minimal', 'nested'])
    for (const size of [10, 100, 300, 500, 1000]) {
      const run = spawnSync(process.execPath, [process.argv[1], String(size), kind], {
        stdio: 'inherit',
      })
      assert.equal(run.status, 0)
    }
} else {
  const size = Number(process.argv[2])
  const kind = process.argv[3]
  const { Model, Config } = await import('aonida')
  const { text, group, select } = await import('aonida/fields')
  const nested = kind === 'nested'
  const shapes = Array.from({ length: size }, (_, i) =>
    Model({
      name:
        'record' +
        String.fromCharCode(
          97 + Math.floor(i / 676),
          97 + (Math.floor(i / 26) % 26),
          97 + (i % 26),
        ),
      schema: {
        title: text(),
        ...(nested && {
          details: group({ fields: { code: text().optional() } }),
          tier: select({ options: ['low', 'high'] }),
        }),
      },
    }),
  )
  const start = performance.now()
  Config({ models: shapes })
  const configMs = performance.now() - start
  const file = resolve('packages/aonida/consumer-test/scale.mts')
  const schema = nested
    ? "title: text(), details: group({ fields: { code: text().optional() } }), tier: select({ options: ['low','high'] })"
    : 'title: text()'
  const inferred = process.argv[4] === '--inferred-export'
  const source = `
import { Config, Model, createApp, type AppConfig } from 'aonida'
import { text, group, select } from 'aonida/fields'
${shapes.map(({ name }) => 'export const ' + name + " = Model({ name: '" + name + "', schema: { " + schema + ' } })').join('\n')}
const config = Config({ models: [${shapes.map(({ name }) => name).join(', ')}] })
// Keep literal inference in this application. Publish a bounded declaration to the host.
const runtimeConfig${inferred ? '' : ': AppConfig'} = config
export default runtimeConfig
const app = await createApp(config)
const row = await app.api.create({ model: 'recordaaa', data: { title: 'X'${nested ? ", details: {}, tier: 'low'" : ''} } })
row.title
`
  const options = {
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    target: ts.ScriptTarget.ES2022,
    declaration: true,
    emitDeclarationOnly: true,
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
  const before = performance.now()
  if (process.env.TRACE_SCALE) console.error({ kind, size, configMs })
  const diagnostics = [
    ...service.getSyntacticDiagnostics(file),
    ...service.getSemanticDiagnostics(file),
  ]
  const diagnosticsMs = performance.now() - before
  if (inferred) {
    assert.deepEqual(diagnostics.map(error => error.code), [7056])
    assert.equal(source.slice(diagnostics[0].start, diagnostics[0].start + diagnostics[0].length), 'runtimeConfig')
    console.log(JSON.stringify({ kind, size, diagnostic: 'TS7056' }))
    service.dispose()
    process.exit(0)
  }
  assert.deepEqual(
    diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')),
    [],
  )
  if (process.env.TRACE_SCALE) console.error({ diagnosticsMs })
  function complete(needle, offset) {
    const now = performance.now()
    const result = service.getCompletionsAtPosition(file, source.lastIndexOf(needle) + offset, {})
    return { ms: performance.now() - now, names: new Set(result?.entries.map((item) => item.name)) }
  }
  const fields = complete('row.title', 4)
  assert.ok(fields.names.has('title'))
  const names = complete("'recordaaa'", 1)
  assert.equal(names.names.size, size)
  const program = service.getProgram()
  const instantiations = program.getInstantiationCount()
  const emit = service.getEmitOutput(file, true)
  assert.equal(emit.emitSkipped, false)
  const bytes = emit.outputFiles.reduce((sum, output) => sum + Buffer.byteLength(output.text), 0)
  assert.ok(bytes)
  assert.ok(emit.outputFiles.some((file) => file.text.includes('runtimeConfig: AppConfig')))
  console.log(
    JSON.stringify({
      kind,
      size,
      configMs,
      diagnosticsMs,
      fieldMs: fields.ms,
      modelMs: names.ms,
      instantiations,
      bytes,
      rssMiB: process.memoryUsage().rss / 1048576,
    }),
  )
  service.dispose()
}
