import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import ts from 'typescript'

const run = promisify(execFile)

/** Replay old public requests against each declaration regenerated inside the packed starter. */
export async function installedStarterContract(cli, options) {
  const model = join(options.cwd, 'src/models/article.many.ts')
  const generated = join(options.cwd, 'content.generated.ts')
  const original = await readFile(model, 'utf8')
  const originalGenerated = await readFile(generated, 'utf8').catch(() => undefined)
  const baselinePath = join(options.cwd, 'article.public-contract.json')
  const configured = original.replace(
    "content: { public: true } }),",
    "content: { public: true, filter: ['equals', 'contains'], sort: true } }),",
  )
  assert.notEqual(configured, original, 'Packed starter article title fixture must be found')

  const invoke = async (args, expected = 0) => {
    let result
    try { result = await run(cli, args, options) }
    catch (error) { result = error }
    assert.equal(result.code ?? 0, expected, `${args.join(' ')}: ${result.stderr || result.stdout}`)
    return result
  }
  const typecheck = async (operation, request) => {
    const file = join(options.cwd, 'starter-replay.mts')
    const source = `import { createClient } from '@aonida/sdk'
import type { ContentSchema } from './content.generated.js'
const client = createClient<ContentSchema>({ url: 'https://example.test' })
// @ts-expect-error packed starter removed ${operation}
client.find({ model: 'article', ${request} })
`
    await writeFile(file, source)
    const service = ts.createLanguageService({
      ...ts.sys,
      useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
      getCompilationSettings: () => ({ module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2022, strict: true, types: [] }),
      getScriptFileNames: () => [file],
      getScriptVersion: () => '1',
      getCurrentDirectory: () => options.cwd,
      getDefaultLibFileName: ts.getDefaultLibFilePath,
      getScriptSnapshot(path) {
        const content = ts.sys.readFile(path)
        return content === undefined ? undefined : ts.ScriptSnapshot.fromString(content)
      },
    })
    try {
      const diagnostics = ts.getPreEmitDiagnostics(service.getProgram())
      assert.deepEqual(diagnostics, [], `${operation}: ${ts.formatDiagnostics(diagnostics, {
        getCurrentDirectory: () => options.cwd, getCanonicalFileName: path => path, getNewLine: () => '\n',
      })}`)
    } finally { service.dispose() }
  }

  try {
    await writeFile(model, configured)
    const baseline = await invoke(['app:contract', 'article', '--json'])
    const snapshot = JSON.parse(baseline.stdout)
    await writeFile(baselinePath, JSON.stringify(snapshot))
    await invoke(['types:generate', 'content.generated.ts'])
    const cases = /** @type {const} */ ([
      ['sort', "sort: 'title'", "sort: true", 'sort: false'],
      ['filter', "where: { title: { contains: 'A' } }", ", 'contains'", ''],
      ['selection', 'select: { title: true }', 'content: { public: true, filter: [\'equals\', \'contains\'], sort: true }', 'content: { public: false }'],
    ])
    for (const [operation, request, before, after] of cases) {
      const candidate = configured.replace(before, after)
      assert.notEqual(candidate, configured, `${operation} candidate must modify the packed starter`)
      await writeFile(model, candidate)
      const compared = await invoke(['app:contract', 'article', '--baseline', baselinePath, '--json'], 1)
      const report = JSON.parse(compared.stdout)
      assert.ok(report.changes.some(change => change.change === 'breaking' && change.operation === operation), JSON.stringify(report))
      await invoke(['types:generate', 'content.generated.ts'])
      await typecheck(operation, request)
    }
  } finally {
    await writeFile(model, original)
    if (originalGenerated === undefined) await import('node:fs/promises').then(fs => fs.rm(generated, { force: true }))
    else await writeFile(generated, originalGenerated)
    await import('node:fs/promises').then(fs => fs.rm(baselinePath, { force: true }))
  }
}
