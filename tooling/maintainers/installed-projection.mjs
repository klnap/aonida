import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import ts from 'typescript'
import { Model } from '../../packages/aonida/dist/packages/aonida/src/index.js'
import { text } from '../../packages/aonida/dist/packages/aonida/src/fields.js'
import { compileAppSchema } from '../../packages/aonida/dist/packages/aonida/src/application/app-services.js'
import { generateContentTypes } from '../../packages/aonida/dist/packages/aonida/src/typegen/typegen.js'
import { publicQuerySchema } from '../../packages/aonida/dist/packages/modules/content/index.js'

export async function installedProjection(cwd) {
  const article = (options) => Model({
    name: 'article', content: { public: true },
    schema: {
      title: text({ content: options ?? { public: true, filter: ['equals', 'contains'], sort: true } }),
      privateNote: text(),
    },
  })
  const schema = compileAppSchema({ models: [article()] })
  const metadata = publicQuerySchema(schema, false)
  const fields = metadata.models.find(model => model.id === 'article').fields
  assert.deepEqual(fields.map(field => field.name), ['title'])
  const generated = generateContentTypes(schema, { cursorAvailable: false })
  assert.doesNotMatch(generated, /privateNote/)
  await writeFile(join(cwd, 'content.generated.ts'), generated)
  const file = join(cwd, 'projection.mts')
  const source = `
import { createClient, type Select } from '@aonida/sdk'
import type { ContentSchema } from './content.generated.js'
const client = createClient<ContentSchema>({ url: 'https://example.test' })
const select = { title: true } satisfies Select<ContentSchema, 'article'>
const result = await client.find({ model: 'article', select })
await client.find({ model: 'article', where: { title: { contains: 'A' } } })
await client.find({ model: 'article', sort: 'title' })
const title: string | null = result.results[0]!.title
const invalid = { title: true, privateNote: true } satisfies Select<ContentSchema, 'article'>
`
  await writeFile(file, source)
  const service = ts.createLanguageService({
    ...ts.sys,
    useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
    getCompilationSettings: () => ({
      module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2022, strict: true, types: [],
    }),
    getScriptFileNames: () => [file],
    getScriptVersion: () => '1',
    getCurrentDirectory: () => cwd,
    getDefaultLibFileName: ts.getDefaultLibFilePath,
    getScriptSnapshot(path) {
      const content = ts.sys.readFile(path)
      return content === undefined ? undefined : ts.ScriptSnapshot.fromString(content)
    },
  })
  try {
    const errors = ts.getPreEmitDiagnostics(service.getProgram())
    assert.deepEqual(errors.map(error => [error.file?.fileName, error.start, error.code]),
      [[file, source.indexOf('privateNote'), 2353]], ts.formatDiagnostics(errors, {
        getCurrentDirectory: () => cwd, getCanonicalFileName: path => path, getNewLine: () => '\n',
      }))
    const entries = service.getCompletionsAtPosition(file, source.indexOf('title: true'), {}).entries
    assert.deepEqual(entries.map(entry => entry.name).filter(key => ['title', 'privateNote'].includes(key)), ['title'])
  } finally {
    service.dispose()
  }

  // Regenerate the declaration for each candidate and compile the old public request
  // from a separate SDK consumer. This checks generated package types, not only planner behavior.
  const cases = /** @type {const} */ ([
    ['sort', { public: true, filter: ['equals', 'contains'], sort: false }, "sort: 'title'"],
    ['filter', { public: true, filter: ['equals'], sort: true }, "where: { title: { contains: 'A' } }"],
    ['selection', { public: false }, 'select: { title: true }'],
  ])
  for (const [operation, options, request] of cases) {
    const candidate = compileAppSchema({ models: [article(options)] })
    await writeFile(join(cwd, 'content.generated.ts'), generateContentTypes(candidate, { cursorAvailable: false }))
    const candidateFile = join(cwd, 'replay.mts')
    const source = `import { createClient } from '@aonida/sdk'
import type { ContentSchema } from './content.generated.js'
const client = createClient<ContentSchema>({ url: 'https://example.test' })
// @ts-expect-error this request used to be supported, but the candidate removed ${operation}
client.find({ model: 'article', ${request} })
`
    await writeFile(candidateFile, source)
    const candidateService = ts.createLanguageService({
      ...ts.sys,
      useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
      getCompilationSettings: () => ({
        module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2022, strict: true, types: [],
      }),
      getScriptFileNames: () => [candidateFile],
      getScriptVersion: () => '1',
      getCurrentDirectory: () => cwd,
      getDefaultLibFileName: ts.getDefaultLibFilePath,
      getScriptSnapshot(path) {
        const content = ts.sys.readFile(path)
        return content === undefined ? undefined : ts.ScriptSnapshot.fromString(content)
      },
    })
    try {
      const errors = ts.getPreEmitDiagnostics(candidateService.getProgram())
      assert.deepEqual(errors, [], `${operation}: ${ts.formatDiagnostics(errors, {
        getCurrentDirectory: () => cwd, getCanonicalFileName: path => path, getNewLine: () => '\n',
      })}`)
    } finally {
      candidateService.dispose()
    }
  }
}
