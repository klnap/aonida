import { parse } from 'acorn'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// Only diagnostics created at the discovery boundary are safe to show in the CLI.
const diagnostics = new WeakMap<Error, string>()

export function featureDiagnostic(error: unknown): string | undefined {
  return error instanceof Error ? diagnostics.get(error) : undefined
}

function failure(message: string): Error {
  const error = new Error(message)
  diagnostics.set(error, message)
  return error
}

function displayPath(value: string): string {
  const path = value.split('?', 1)[0]!.replaceAll('\\', '/')
  return /^(?:(?:module|package):)?[a-zA-Z0-9_@./#-]{1,250}$/.test(path) && !path.startsWith('/') ? path : '[private path]'
}

export function forbiddenDashboardImport(specifier: string, importer?: string): Error {
  const file = (path: string) => displayPath(isAbsolute(path) ? relative(process.cwd(), path) : path)
  return failure(`Server import ${file(specifier)} is unavailable in the Dashboard${importer ? ` (imported from ${file(importer)})` : ''}.`)
}

export type FeatureEnvironment = 'browser' | 'server'
export type FeatureKind = 'dashboard' | 'translation'
export type TranslationChannel = 'dashboard' | 'email' | 'sms'

export interface FeatureEntry {
  readonly owner: string
  readonly kind: FeatureKind
  readonly name: string
  readonly environment: FeatureEnvironment
  readonly source: string
  readonly channel?: TranslationChannel
}

export interface FeatureManifest {
  readonly version: 1
  readonly entries: readonly FeatureEntry[]
}

interface ResolvedFeature extends FeatureEntry {
  readonly specifier?: string
  readonly file: string
}

export interface FeatureDiscovery {
  readonly manifest: FeatureManifest
  readonly resolved: readonly ResolvedFeature[]
}

interface ModuleLike { readonly name: string; readonly enabled?: boolean }
interface ConfigLike {
  readonly modules?: readonly ModuleLike[]
  readonly dashboard?: { readonly entry?: string }
}

interface ModuleReference { readonly file: string; readonly specifier: string; readonly name?: string }

function packageName(specifier: string): string | undefined {
  if (specifier.startsWith('.') || isAbsolute(specifier)) return undefined
  const parts = specifier.split('/')
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
}

async function declaredOwnerRoot(file: string, specifier: string): Promise<string> {
  const name = packageName(specifier)
  const fallback = dirname(file)
  if (!name) return fallback
  let directory = fallback
  while (true) {
    try {
      const metadata = JSON.parse(await readFile(resolve(directory, 'package.json'), 'utf8')) as { name?: unknown }
      if (metadata.name === name) return directory
    } catch (error) {
      if (!missingPath(error) && !(error instanceof SyntaxError)) throw error
    }
    const parent = dirname(directory)
    if (parent === directory) return fallback
    directory = parent
  }
}

type AstNode = { readonly type: string; readonly [key: string]: unknown }

function astNode(value: unknown): value is AstNode {
  return value !== null && typeof value === 'object' && 'type' in value && typeof value.type === 'string'
}

function astArray(value: unknown): readonly unknown[] | undefined {
  return Array.isArray(value) ? value : undefined
}

function astIdentifier(value: unknown): string | undefined {
  return astNode(value) && value.type === 'Identifier' && typeof value.name === 'string' ? value.name : undefined
}

function astPropertyName(value: unknown): string | undefined {
  if (astIdentifier(value)) return astIdentifier(value)
  return astNode(value) && value.type === 'Literal' && typeof value.value === 'string' ? value.value : undefined
}

type SourceLoader = 'js' | 'jsx' | 'ts' | 'tsx'

function parseApplicationConfig(text: string, loader: SourceLoader): { body: readonly AstNode[] } {
  const source = typeof Bun !== 'undefined'
    ? new Bun.Transpiler({ loader }).transformSync(text)
    : text
  const { body } = parse(source, { ecmaVersion: 'latest', sourceType: 'module' })
  return { body: Array.from<unknown>(body).filter(astNode) }
}

async function resolveModuleFile(specifier: string, configFile: string): Promise<string> {
  if (typeof Bun !== 'undefined') return Bun.resolveSync(specifier, dirname(configFile))
  const { createRequire } = await import('node:module')
  const require = createRequire(pathToFileURL(configFile))
  try { return require.resolve(specifier) }
  catch (error) {
    if (!specifier.startsWith('.')) throw error
    const raw = resolve(dirname(configFile), specifier)
    const candidates = /\.m?js$/.test(raw)
      ? [raw.replace(/\.m?js$/, '.ts'), raw.replace(/\.m?js$/, '.tsx'), raw.replace(/\.m?js$/, '.mts'), raw]
      : [raw, `${raw}.ts`, `${raw}.tsx`, `${raw}.js`]
    for (const candidate of candidates) {
      try { return await realpath(candidate) } catch (candidateError) { if (!missingPath(candidateError)) throw candidateError }
    }
    throw error
  }
}

function moduleEntries(source: { body: readonly AstNode[] }, modules?: readonly ModuleLike[]): readonly string[] | undefined {
  const configLocals = new Set<string>()
  const imports = importedLocals(source.body)
  for (const statement of source.body) {
    if (statement.type !== 'ImportDeclaration' || !astNode(statement.source) || statement.source.value !== 'aonida') continue
    for (const item of astArray(statement.specifiers) ?? []) {
      if (!astNode(item) || !astNode(item.imported) || item.imported.name !== 'Config') continue
      const local = astIdentifier(item.local)
      if (local) configLocals.add(local)
    }
  }
  const defaults = source.body.filter(statement => statement.type === 'ExportDefaultDeclaration')
  if (defaults.length !== 1) return undefined
  const configCall = defaults[0]!.declaration
  if (!astNode(configCall) || configCall.type !== 'CallExpression' || !configLocals.has(astIdentifier(configCall.callee) ?? '')) return undefined
  const options = (astArray(configCall.arguments) ?? [])[0]
  if (!astNode(options) || options.type !== 'ObjectExpression') return undefined
  const properties = astArray(options.properties) ?? []
  if (properties.some(property => astNode(property) && (property.type === 'SpreadElement' ||
      property.type === 'Property' && property.computed === true))) return undefined
  const moduleProperties = properties.filter((property): property is AstNode => astNode(property) && property.type === 'Property' &&
    astPropertyName(property.key) === 'modules')
  if (moduleProperties.length === 0) return modules?.length ? undefined : []
  if (moduleProperties.length !== 1) return undefined
  const moduleArray = moduleProperties[0]!.value
  if (!astNode(moduleArray) || moduleArray.type !== 'ArrayExpression') return undefined
  const elements = astArray(moduleArray.elements) ?? []
  if (elements.some(element => !astNode(element)) || modules && elements.length !== modules.length) return undefined
  const specifiers: string[] = []
  for (const element of elements) {
    if (!astNode(element)) return undefined
    const local = element.type === 'Identifier' ? astIdentifier(element) :
      element.type === 'CallExpression' ? astIdentifier(element.callee) : undefined
    const specifier = local && imports.get(local)
    if (!specifier || isAbsolute(specifier) || specifier.includes(':') || specifier === 'aonida' || specifier.startsWith('aonida/')) return undefined
    specifiers.push(specifier)
  }
  return new Set(specifiers).size === specifiers.length ? specifiers : undefined
}

function importedLocals(body: readonly AstNode[]): Map<string, string> {
  const importByLocal = new Map<string, string>()
  for (const statement of body) {
    if (statement.type !== 'ImportDeclaration' || !astNode(statement.source) || typeof statement.source.value !== 'string') continue
    const specifier = statement.source.value
    for (const imported of astArray(statement.specifiers) ?? []) {
      if (!astNode(imported)) continue
      const local = astIdentifier(imported.local)
      if (local) importByLocal.set(local, specifier)
    }
  }
  return importByLocal
}

async function registeredModuleReferences(configFile: string, modules?: readonly ModuleLike[]): Promise<ModuleReference[] | undefined> {
  let text: string
  try { text = await readFile(configFile, 'utf8') }
  catch (error) { if (missingPath(error)) return []; throw error }
  const extension = extname(configFile).slice(1).replace(/^[cm]/, '')
  const loader: SourceLoader = extension === 'tsx' || extension === 'jsx' ? 'tsx' : extension === 'js' ? 'js' : 'ts'
  let transformed = text
  try {
    if (typeof Bun === 'undefined') {
      const moduleApi = await import('node:module')
      if (moduleApi.stripTypeScriptTypes) transformed = moduleApi.stripTypeScriptTypes(text, { mode: 'strip' })
    }
    const parsed = parseApplicationConfig(transformed, loader)
    const specifiers = moduleEntries(parsed, modules)
    if (!specifiers) return undefined
    const resolved = await Promise.all(specifiers.map(async (specifier, index) => {
      try {
        const file = await resolveModuleFile(specifier, configFile)
        const realFile = await realpath(file).catch(() => resolve(file))
        return { file: realFile, specifier, ...(modules && { name: modules[index]!.name }) }
      } catch { return undefined }
    }))
    if (resolved.some(reference => !reference)) return undefined
    return resolved.filter(reference => reference !== undefined)
  } catch (error) {
    if (error instanceof SyntaxError) return undefined
    if (error !== null && typeof error === 'object' && 'name' in error &&
        (error.name === 'BuildMessage' || error.name === 'TranspilerError' || error.name === 'TypeScriptError')) return undefined
    throw error
  }
}

export async function registeredModuleRoots(configFile: string): Promise<string[]> {
  const references = await registeredModuleReferences(configFile)
  if (!references) return []
  const paths = await Promise.all(references.map(reference => declaredOwnerRoot(reference.file, reference.specifier)))
  return [...new Set(paths)].sort()
}

function inside(parent: string, child: string): boolean {
  const path = relative(parent, child)
  return path !== '' && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)
}

function missingPath(error: unknown): boolean {
  return error !== null && typeof error === 'object' && 'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
}

async function safeFile(path: string, ownerRoot: string): Promise<string | undefined> {
  try {
    const [file, boundary] = await Promise.all([realpath(path), realpath(ownerRoot)])
    if (!inside(boundary, file) || !(await lstat(file)).isFile()) return undefined
    return file
  } catch (error) {
    if (missingPath(error)) return undefined
    throw error
  }
}

async function candidates(directory: string, ownerRoot: string, channel: TranslationChannel, owner: string): Promise<ResolvedFeature[]> {
  const output: ResolvedFeature[] = []
  let names: string[]
  try {
    const actual = await realpath(directory)
    if (!inside(ownerRoot, actual)) return output
    names = await readdir(actual)
  }
  catch (error) {
    if (missingPath(error)) return output
    throw error
  }
  for (const name of names.filter(value => /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*\.ts$/.test(value)).sort()) {
    const file = await safeFile(resolve(directory, name), ownerRoot)
    if (!file) continue
    const locale = name.slice(0, -3)
    const source = relative(ownerRoot, file).split(sep).join('/')
    output.push({ owner, kind: 'translation', name: locale, environment: channel === 'dashboard' ? 'browser' : 'server', channel, source, file })
  }
  return output
}

function relativeSource(root: string, file: string): string {
  const path = relative(root, file).split(sep).join('/')
  if (!path || path.startsWith('../') || path === '..' || isAbsolute(path)) throw new Error('Feature source must resolve under its declared owner.')
  return path
}

function manifestEntry(entry: ResolvedFeature): FeatureEntry {
  return { owner: entry.owner, kind: entry.kind, name: entry.name, environment: entry.environment,
    source: entry.source, ...(entry.channel && { channel: entry.channel }) }
}

// Package exports are the ordered browser registrations. Never enumerate source folders.
async function frameworkDashboardEntries(config: ConfigLike): Promise<ResolvedFeature[]> {
  const directory = dirname(fileURLToPath(import.meta.url))
  const source = extname(import.meta.url) === '.ts'
  const root = resolve(directory, source ? '../..' : '../../../../..')
  const metadata = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8')) as {
    exports: Record<string, { import?: string }>
  }
  const entries: ResolvedFeature[] = []
  for (const [path, target] of Object.entries(metadata.exports)) {
    const name = /^\.\/dashboard\/modules\/([a-z-]+)$/.exec(path)?.[1]
    if (!name || config.modules?.some(item => item.name === name && item.enabled === false)) continue
    const specifier = 'aonida' + path.slice(1)
    const file = source
      ? await safeFile(resolve(root, '../modules', name, 'dashboard/index.tsx'), resolve(root, '../modules', name))
      : target.import && await safeFile(resolve(root, target.import), root)
    if (!file) throw failure(`Missing Dashboard entry for module:${name} at ${specifier}.`)
    entries.push({ owner: 'module:' + name, kind: 'dashboard', name: 'dashboard', environment: 'browser', source: specifier, file, specifier })
  }
  return entries
}

export async function discoverFeatures(input: { root: string; source: string; config: ConfigLike }): Promise<FeatureDiscovery> {
  const root = await realpath(input.root)
  const configPath = await realpath(input.source)
  const references = await registeredModuleReferences(configPath, input.config.modules ?? []) ?? []
  const registered = await frameworkDashboardEntries(input.config)
  const resolved: ResolvedFeature[] = [...registered]
  const explicit = input.config.dashboard?.entry
  const appEntry = explicit ? resolve(root, explicit) : resolve(root, 'dashboard.tsx')
  const appSource = await safeFile(appEntry, root)
  if (explicit && !appSource) throw failure('dashboard.entry must point to an existing file inside the application.')
  if (appSource) resolved.push({ owner: 'application', kind: 'dashboard', name: 'dashboard', environment: 'browser', source: relativeSource(root, appSource), file: appSource })

  for (const reference of references) {
    const module = input.config.modules?.find(item => item.name === reference.name)
    if (!module || module.enabled === false) continue
    const moduleFile = reference.file
    const ownerRoot = await declaredOwnerRoot(moduleFile, reference.specifier)
    const packageSpecifier = packageName(reference.specifier)
    const ownerSource = (file: string) => {
      if (packageSpecifier) return `package:${reference.specifier}#${relative(ownerRoot, file).split(sep).join('/')}`
      return inside(root, file) ? relativeSource(root, file) : `module:${module.name}#${relativeSource(ownerRoot, file)}`
    }
    const dashboard = await safeFile(resolve(ownerRoot, 'dashboard/index.tsx'), ownerRoot)
    if (dashboard) resolved.push({ owner: `module:${module.name}`, kind: 'dashboard', name: 'dashboard', environment: 'browser', source: ownerSource(dashboard), file: dashboard })
    for (const [channel, directory] of [
      ['dashboard', 'dashboard/i18n'], ['email', 'notifications/emails/i18n'], ['sms', 'notifications/sms/i18n'],
    ] as const) {
      for (const entry of await candidates(resolve(ownerRoot, directory), ownerRoot, channel, `module:${module.name}`)) {
        // Package companions may live outside the project. Keep the public manifest portable and package-relative.
        resolved.push({ ...entry, source: ownerSource(entry.file) })
      }
    }
  }
  const identities = new Map<string, ResolvedFeature>()
  for (const entry of resolved) {
    const key = `${entry.owner}\0${entry.kind}\0${entry.name}\0${entry.channel ?? ''}`
    const previous = identities.get(key)
    if (previous && previous.file !== entry.file) {
      throw failure(`Ambiguous ${entry.kind} for ${displayPath(entry.owner)} (${entry.name}). ${displayPath(previous.source)} conflicts with ${displayPath(entry.source)}.`)
    }
    if (!previous) identities.set(key, entry)
  }
  // Order by the complete identity using code units, independent of the host locale.
  const unique = [...identities.keys()].sort().map(key => identities.get(key)!)
  const ordered = [...registered, ...unique.filter(entry => !entry.specifier)]
  return { manifest: { version: 1, entries: ordered.map(manifestEntry) }, resolved: ordered }
}

export async function writeFeatureManifest(directory: string, manifest: FeatureManifest): Promise<void> {
  const root = await realpath(directory)
  const state = resolve(root, '.aonida')
  await mkdir(state, { recursive: true })
  const stateReal = await realpath(state)
  if (!inside(root, stateReal)) throw new Error('.aonida must be a directory inside the application.')
  await writeFeatureManifestTo(resolve(stateReal, 'features.json'), manifest)
}

export async function writeFeatureManifestTo(path: string, manifest: FeatureManifest): Promise<void> {
  const parent = dirname(path)
  await mkdir(parent, { recursive: true })
  const temporary = resolve(parent, `.features-${randomUUID()}.tmp`)
  const contents = `${JSON.stringify(manifest, null, 2)}\n`
  try {
    try { if ((await lstat(path)).isFile() && await readFile(path, 'utf8') === contents) return }
    catch (error) { if (!missingPath(error)) throw error }
    await writeFile(temporary, contents, { flag: 'wx', mode: 0o600 })
    await rename(temporary, path)
  } finally { await rm(temporary, { force: true }) }
}
