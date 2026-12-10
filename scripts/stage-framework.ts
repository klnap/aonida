import { chmod, cp, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = fileURLToPath(new URL('../', import.meta.url))
const dist = resolve(root, 'packages/aonida/dist')
const implementations = [
  'runtime',
  'modules',
  'api',
  'dashboard',
  'sdk',
  'cli',
  'mcp',
  'providers/storage/local',
  'providers/storage/sanity',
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
  const target = join(dist, 'implementation', manifest.name.split('/')[1]!)
  for (const [subpath, entry] of Object.entries(manifest.exports)) {
    const key = subpath === '.' ? manifest.name : manifest.name + subpath.slice(1)
    const paths = typeof entry === 'string' ? { import: entry } : entry
    const toArtifact = (file: string) => {
      if (!file.startsWith('./dist/'))
        throw new Error(`Invalid framework build target ${key}: ${file}`)
      return join(target, file.slice('./dist/'.length))
    }
    internal.set(key, {
      import: toArtifact(paths.import),
      ...(paths.types ? { types: toArtifact(paths.types) } : {}),
    })
  }
  await cp(join(workspace, 'dist'), target, { recursive: true })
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

/** Link workspace imports within the installed framework without copying workspace package manifests. */
for (const entry of await readdir(dist, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !/\.(?:js|d\.ts)$/.test(entry.name)) continue
  const path = join(entry.parentPath, entry.name)
  const source = await readFile(path, 'utf8')
  if (!source.includes('@aonida/')) continue
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true)
  const edits: { start: number; end: number; value: string }[] = []
  function visit(node: ts.Node) {
    if (ts.isStringLiteral(node) && isModuleSpecifier(node)) {
      const match = internal.get(node.text)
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
await Promise.all([
  cp(join(root, 'docs/aonida'), join(dist, 'docs'), { recursive: true }),
  cp(join(root, 'packages/aonida/src/dashboard.html'), join(dist, 'dashboard.html')),
  chmod(join(dist, 'cli.js'), 0o755),
])
