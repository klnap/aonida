import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import { resolve, relative } from 'node:path'
import ts from 'typescript'
import architecture from '../../tsconfig.architecture.json' with { type: 'json' }

const root = resolve(import.meta.dirname, '../..')
const config = resolve(root, 'tsconfig.architecture.json')
const extensions = /\.[cm]?[jt]sx?$/
const declaration = resolve(root, 'packages/aonida/src/dashboard/tiptap-commands.d.ts')

function project(files) {
  // Resolve cross-package imports from source even before the first distribution build.
  return ts.parseJsonConfigFileContent(
    {
      extends: config,
      files,
      compilerOptions: {
        paths: {
          ...architecture.compilerOptions.paths,
          'aonida/database/postgres': ['./packages/aonida/src/database/postgres/index.ts'],
        },
        noEmit: true,
        allowImportingTsExtensions: true,
        types: ['node', 'bun'],
        typeRoots: ['node_modules/@types', 'packages/aonida/node_modules/@types'],
      },
    },
    ts.sys,
    root,
  )
}

export function directImporters(paths) {
  const sources = paths.filter(
    (path) => extensions.test(path) && !/(?:^|\.)test\.[cm]?[jt]sx?$/.test(path),
  )
  if (!sources.length) return []
  const changed = new Set(sources.map((path) => resolve(root, path)))
  const { options } = project(sources)
  const cache = ts.createModuleResolutionCache(root, (path) => path, options)
  const candidates = execFileSync(
    'git',
    [
      'ls-files',
      '-z',
      '--',
      'packages',
      'apps/playground',
      'apps/web',
      'scripts',
      'tooling',
      'tests',
    ],
    { cwd: root, encoding: 'utf8' },
  ).split('\0')
  return candidates.filter((path) => {
    const file = resolve(root, path)
    if (
      !extensions.test(path) ||
      changed.has(file) ||
      !lstatSync(file, { throwIfNoEntry: false })?.isFile()
    )
      return false
    const text = readFileSync(file, 'utf8')
    return ts.preProcessFile(text, true, true).importedFiles.some(({ fileName }) => {
      if (
        !fileName.startsWith('.') &&
        !fileName.startsWith('@/') &&
        !/^@?aonida(?:\/|$)/.test(fileName)
      )
        return false
      const { resolvedModule } = ts.resolveModuleName(fileName, file, options, ts.sys, cache)
      return resolvedModule && changed.has(resolve(resolvedModule.resolvedFileName))
    })
  })
}

export function checkFiles(files) {
  if (!files.length) throw Error('Expected TypeScript inputs')
  const inputs = files.map((file) => resolve(root, file))
  // Match tsconfig.registered.json: its module augmentation changes every consumer's types.
  const registered = resolve(root, 'packages/aonida/consumer-test/registered.type-test.ts')
  // The crash worker loads the built host in Node. Its public imports must use the same declarations.
  const workflows = resolve(root, 'packages/aonida/postgres-test/workflows') + '/'
  const groups = Map.groupBy(inputs, (file) => {
    if (file === registered) return 'registered'
    if (file.startsWith(workflows)) return 'built'
    if (file.startsWith(resolve(root, 'packages/create-aonida/starter') + '/') ||
        file.startsWith(resolve(root, 'tooling/maintainers/fixtures/loans') + '/')) return 'consumer'
    return 'source'
  })
  return [...groups].flatMap(([kind, group]) => checkProgram(group, kind))
}

function checkProgram(inputs, kind) {
  const parsed = project([...inputs, declaration])
  if (kind === 'built') parsed.options.paths = {}
  // Uninstalled consumer fixtures share the framework's Zod peer during source checks.
  if (kind === 'consumer') parsed.options.paths.zod = ['./packages/aonida/node_modules/zod']
  const program = ts.createProgram(parsed.fileNames, parsed.options)
  const diagnostics = [
    ...parsed.errors,
    ...program.getOptionsDiagnostics(),
    ...program.getGlobalDiagnostics(),
  ]
  for (const file of inputs) {
    const source = program.getSourceFile(file)
    if (!source) {
      diagnostics.push({
        category: ts.DiagnosticCategory.Error,
        code: 0,
        file: undefined,
        start: undefined,
        length: undefined,
        messageText: 'Missing TypeScript input ' + relative(root, file),
      })
      continue
    }
    diagnostics.push(
      ...program.getSyntacticDiagnostics(source),
      ...program.getSemanticDiagnostics(source),
    )
  }
  return diagnostics
}

if (import.meta.main) {
  const diagnostics = checkFiles(process.argv.slice(2))
  if (diagnostics.length) {
    console.error(
      ts.formatDiagnostics(diagnostics, {
        getCurrentDirectory: () => root,
        getCanonicalFileName: (path) => path,
        getNewLine: () => '\n',
      }),
    )
    process.exitCode = 1
  }
}
