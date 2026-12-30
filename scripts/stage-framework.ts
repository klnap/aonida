import { chmod, cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { catalogue } from '../packages/aonida/src/application/offline-catalogue.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const dist = resolve(root, 'packages/aonida/dist')
const implementations = [
  'modules',
  'sdk',
  'cli',
  'mcp',
  'providers/storage/local',
  'providers/storage/sanity',
  'providers/storage/s3',
  'providers/email/smtp',
  'providers/translation/deepl',
]
const internal = new Map<string, { import: string; types?: string }>()
for (const directory of implementations) {
  const workspace = resolve(root, 'packages', directory)
  const manifest: {
    name: string
    exports: Record<string, string | { import: string; types?: string }>
  } = JSON.parse(await readFile(join(workspace, 'package.json'), 'utf8'))
  const packageName = manifest.name.split('/')[1]!
  const target = join(dist, 'implementation', packageName)
  for (const [subpath, entry] of Object.entries(manifest.exports)) {
    const key = subpath === '.' ? manifest.name : manifest.name + subpath.slice(1)
    const paths = typeof entry === 'string' ? { import: entry } : entry
    const toArtifact = (file: string) => {
      if (!file.startsWith('./dist/'))
        throw new Error(`Invalid framework build target ${key}: ${file}`)
      const output = file.slice('./dist/'.length)
      if (packageName === 'modules') return join(dist, output)
      return join(target, output)
    }
    internal.set(key, {
      import: toArtifact(paths.import),
      ...(paths.types ? { types: toArtifact(paths.types) } : {}),
    })
  }
  if (packageName === 'modules') {
    await cp(join(workspace, 'dist/packages/modules'), join(dist, 'packages/modules'), {
      recursive: true,
    })
  } else {
    await cp(join(workspace, 'dist'), target, { recursive: true })
  }
}

function isModuleSpecifier(node: ts.StringLiteral): boolean {
  const parent = node.parent
  return (
    ts.isImportDeclaration(parent) ||
    ts.isExportDeclaration(parent) ||
    (ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent)) ||
    (ts.isCallExpression(parent) &&
      (parent.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isPropertyAccessExpression(parent.expression) &&
          ts.isMetaProperty(parent.expression.expression) &&
          parent.expression.name.text === 'resolve')))
  )
}

// Declaration emit can reference private helpers behind public module factories.
const privateDeclarations = new Map([
  ['aonida/internal', 'execution/internal.js'],
  ['aonida/models/module-definition.js', 'models/module-definition.js'],
])

/** Link workspace imports within the installed framework without copying workspace package manifests. */
for (const entry of await readdir(dist, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !/\.(?:js|d\.ts)$/.test(entry.name)) continue
  const path = join(entry.parentPath, entry.name)
  const source = await readFile(path, 'utf8')
  // Keep the private execution barrel relative inside the tarball. Otherwise
  // downstream declaration emit can select it as an author-facing specifier.
  const declaration = path.endsWith('.d.ts')
  if (
    !source.includes('@aonida/') &&
    !(declaration && [...privateDeclarations.keys()].some((key) => source.includes(key)))
  )
    continue
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true)
  const edits: { start: number; end: number; value: string }[] = []
  function visit(node: ts.Node) {
    if (ts.isStringLiteral(node) && isModuleSpecifier(node)) {
      const helper = declaration && privateDeclarations.get(node.text)
      const match =
        (helper
          ? { import: join(dist, 'packages/aonida/src', helper), types: undefined }
          : internal.get(node.text)) ??
        [...internal].flatMap(([key, target]) => {
          const [prefix, suffix] = key.split('*')
          if (suffix === undefined || !node.text.startsWith(prefix!) || !node.text.endsWith(suffix))
            return []
          const value = node.text.slice(prefix!.length, node.text.length - suffix.length)
          return [
            { import: target.import.replace('*', value), types: target.types?.replace('*', value) },
          ]
        })[0]
      if (match) {
        const to =
          path.endsWith('.d.ts') && match.types
            ? match.types.replace(/\.d\.ts$/, '.js')
            : match.import
        const local = relative(dirname(path), to).split(sep).join('/')
        edits.push({
          start: node.getStart(file),
          end: node.end,
          value: JSON.stringify(local.startsWith('.') ? local : './' + local),
        })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  let result = source
  for (const { start, end, value } of edits.reverse())
    result = result.slice(0, start) + value + result.slice(end)
  if (result !== source) await writeFile(path, result)
}
const { version, exports: packageExports } = JSON.parse(
  await readFile(join(root, 'packages/aonida/package.json'), 'utf8'),
)
type GuideImport = { entry: string; symbol: string; local: string; typeOnly: boolean; line: number }
const documents = []
const declarations = new Map<string, string>()
function guideImports(name: string, body: string) {
  const imports: GuideImport[] = []
  for (const match of body.matchAll(/^```[^\n]*\n([\s\S]*?)^```/gm)) {
    const source = ts.createSourceFile('guide.tsx', match[1]!, ts.ScriptTarget.Latest)
    for (const node of source.statements) {
      if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) continue
      const entry = node.moduleSpecifier.text
      const clause = node.importClause
      if (
        !/^aonida(?:\/|$)/.test(entry) ||
        !clause?.namedBindings ||
        !ts.isNamedImports(clause.namedBindings)
      )
        continue
      const target = packageExports['.' + entry.slice('aonida'.length)]?.types
      if (!target) throw new Error(name + ': unknown public entry ' + entry)
      declarations.set(entry, resolve(root, 'packages/aonida', target))
      const line =
        body.slice(0, match.index).split('\n').length +
        1 +
        source.getLineAndCharacterOfPosition(node.getStart(source)).line
      for (const item of clause.namedBindings.elements) {
        const symbol = (item.propertyName ?? item.name).text
        imports.push({
          entry,
          symbol,
          local: item.name.text,
          typeOnly: clause.isTypeOnly || item.isTypeOnly,
          line,
        })
      }
    }
  }
  return imports
}
for (const name of (await readdir(join(root, 'docs/aonida'))).sort()) {
  if (!name.endsWith('.md')) continue
  const body = await readFile(join(root, 'docs/aonida', name), 'utf8')
  const headings = body
    .split(/^```/m)
    .filter((_, index) => index % 2 === 0)
    .flatMap((section) => Array.from(section.matchAll(/^#{1,3} (.+)$/gm), (match) => match[1]))
  documents.push({
    name,
    headings,
    imports: guideImports(name, body),
    sha256: createHash('sha256').update(body).digest('hex'),
  })
}
// Check the declarations actually shipped by each subpath without importing runtime code.
const program = ts.createProgram([...declarations.values()], {
  module: ts.ModuleKind.NodeNext,
  types: [],
  noLib: true,
  skipLibCheck: true,
})
const checker = program.getTypeChecker()
for (const [entry, file] of declarations) {
  const source = program.getSourceFile(file)
  const module = source && checker.getSymbolAtLocation(source)
  if (!module) throw new Error('Missing public declarations for ' + entry)
  const names = new Set(checker.getExportsOfModule(module).map((item) => item.name))
  for (const guide of documents)
    for (const item of guide.imports) {
      if (item.entry === entry && !names.has(item.symbol))
        throw new Error(
          guide.name + ':' + item.line + ' missing export ' + entry + ' ' + item.symbol,
        )
    }
}
const developmentSkill = await readFile(
  join(root, 'docs/aonida/skills/aonida-development/SKILL.md'),
)
await writeFile(
  join(dist, 'packages/aonida/src/application/guidance.json'),
  JSON.stringify({
    formatVersion: 2,
    version,
    documents,
    catalogueSha256: createHash('sha256')
      .update(JSON.stringify([version, catalogue]))
      .digest('hex'),
    developmentSkillSha256: createHash('sha256').update(developmentSkill).digest('hex'),
  }),
)

await Promise.all([
  cp(join(root, 'docs/aonida'), join(dist, 'docs'), { recursive: true }),
  cp(join(root, 'docs/third-party/pwdb-MIT.txt'), join(dist, 'third-party/pwdb-MIT.txt')),
  cp(
    join(root, 'docs/third-party/payload-redirect-MIT.txt'),
    join(dist, 'third-party/payload-redirect-MIT.txt'),
  ),
  cp(
    join(root, 'packages/aonida/src/application/dashboard.html'),
    join(dist, 'packages/aonida/src/application/dashboard.html'),
  ),
  cp(
    join(root, 'packages/aonida/src/database/postgres/framework-schema.sql'),
    join(dist, 'packages/aonida/src/database/postgres/framework-schema.sql'),
  ),
  chmod(join(dist, 'packages/aonida/src/cli.js'), 0o755),
])

await cp(join(root, 'skills/aonida/SKILL.md'), join(dist, 'docs/skills/aonida/SKILL.md'))

// Keep the bare-install baseline identical to the starter without importing
// TypeScript files at runtime under Node.
const baseline = join(root, 'packages/create-aonida/starter/migrations/orm')
const target = join(dist, 'packages/aonida/src/database/postgres/starter')
await mkdir(target, { recursive: true })
for (const name of await readdir(baseline)) {
  if (!name.endsWith('.ts')) continue
  const source = await readFile(join(baseline, name), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  })
  await writeFile(join(target, name.replace(/\.ts$/, '.js')), outputText)
}
