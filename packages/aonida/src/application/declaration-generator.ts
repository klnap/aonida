import { parse } from 'acorn'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { declarationPlacement } from './declaration-placement.js'
import { declarationName as valid } from './declaration-name.js'
const binding = (name: string) => name[0]!.toUpperCase() + name.slice(1)

function literalConfig(source: string) {
  const tree = parse(source, { ecmaVersion: 'latest', sourceType: 'module' })
  const statement = tree.body.find(item => item.type === 'ExportDefaultDeclaration')
  const call = statement?.declaration
  if (call?.type !== 'CallExpression' || call.callee.type !== 'Identifier' || call.callee.name !== 'Config') return
  const config = call.arguments[0]
  if (config?.type !== 'ObjectExpression' || config.properties.some(p => p.type !== 'Property' || p.computed || p.key.type !== 'Identifier')) return
  return { tree, config }
}

function registered(source: string, key: 'models' | 'modules', symbol: string, specifier: string) {
  const parsed = literalConfig(source)
  if (!parsed) return false
  const imported = parsed.tree.body.some(node => node.type === 'ImportDeclaration' && node.source.value === specifier &&
    node.specifiers.some(item => item.type === 'ImportDefaultSpecifier' && item.local.name === symbol))
  if (!imported) return false
  const matches = parsed.config.properties.filter(prop => prop.type === 'Property' && prop.key.type === 'Identifier' && prop.key.name === key)
  const property = matches[0]
  if (matches.length !== 1 || property?.type !== 'Property' || property.value.type !== 'ArrayExpression') return false
  return property.value.elements.filter(item => item?.type === 'Identifier' && item.name === symbol).length === 1
}

function registration(source: string, key: 'models' | 'modules', symbol: string, move?: string) {
  const config = literalConfig(source)?.config
  if (!config) return
  const edits: { start: number; end: number; text: string }[] = []
  let found = false, removed = false
  for (const prop of config.properties) {
    if (prop.type !== 'Property' || prop.key.type !== 'Identifier') return
    const name = prop.key.name
    if (name !== key && !(move && name === 'models')) continue
    const array = prop.value
    if (array.type !== 'ArrayExpression' || array.elements.some(item => item?.type !== 'Identifier')) return
    if (name === key) {
      if (found || array.elements.some(item => item?.type === 'Identifier' && item.name === symbol)) return
      found = true
      const start = array.start + 1
      edits.push({ start, end: start, text: symbol + (array.elements.length ? ', ' : '') })
    } else {
      const index = array.elements.findIndex(item => item?.type === 'Identifier' && item.name === move)
      const item = array.elements[index]
      if (!item || removed || array.elements.slice(index + 1).some(other => other?.type === 'Identifier' && other.name === move)) return
      const next = array.elements[index + 1]
      const previous = array.elements[index - 1]
      const start = previous ? previous.end : item.start
      const end = previous ? item.end : next?.start ?? array.end - 1
      if (/[/]/.test(source.slice(start, end))) return
      edits.push({ start, end, text: '' })
      removed = true
    }
  }
  if (move && !removed) return
  if (!found) edits.push({ start: config.start + 1, end: config.start + 1, text: ` ${key}: [${symbol}], ` })
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    source = source.slice(0, edit.start) + edit.text + source.slice(edit.end)
  }
  return { source, edits }
}

async function existing(path: string) {
  const info = await lstat(path).catch(error => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  if (!info) return
  if (!info.isFile()) throw new Error('Expected a regular declaration file.')
  return readFile(path, 'utf8')
}

// Inspect conventional local registrations without importing application code.
async function registeredName(root: string, source: string, key: 'models' | 'modules', name: string) {
  const parsed = literalConfig(source)
  if (!parsed) return
  const property = parsed.config.properties.find(item =>
    item.type === 'Property' && item.key.type === 'Identifier' && item.key.name === key)
  if (!property) return false
  if (property.type !== 'Property' || property.value.type !== 'ArrayExpression') return
  const imports = new Map<string, string>()
  for (const node of parsed.tree.body) {
    if (node.type !== 'ImportDeclaration' || typeof node.source.value !== 'string') continue
    for (const item of node.specifiers) {
      if (item.type === 'ImportDefaultSpecifier') imports.set(item.local.name, node.source.value)
    }
  }
  for (const item of property.value.elements) {
    if (item?.type !== 'Identifier') return
    const path = imports.get(item.name)
    if (!path || !/^\.\/(?:[\w-]+\/)*[\w-]+\.[jt]s$/.test(path)) return
    const parts = path.slice(2).split('/')
    const file = parts.pop()!
    let directory = root
    for (const part of parts) {
      directory = join(directory, part)
      if (!(await lstat(directory)).isDirectory()) throw new Error('Unsafe declaration directory.')
    }
    const declaration = await existing(join(directory, file.replace(/\.js$/, '.ts'))) ?? await existing(join(directory, file))
    if (!declaration) return
    const tree = parse(declaration, { ecmaVersion: 'latest', sourceType: 'module' })
    const call = tree.body.find(node => node.type === 'ExportDefaultDeclaration')?.declaration
    if (call?.type !== 'CallExpression' || call.arguments[0]?.type !== 'ObjectExpression') return
    const entries = call.arguments[0].properties
    if (entries.some(entry => entry.type !== 'Property' || entry.computed)) return
    const id = entries.find(entry => entry.type === 'Property' && entry.key.type === 'Identifier' && entry.key.name === 'name')
    if (id?.type !== 'Property' || id.value.type !== 'Literal' || typeof id.value.value !== 'string') return
    if (id.value.value === name) return true
  }
  return false
}

export async function generateDeclaration(root: string, kind: 'model' | 'module', name: string, move?: string, apply?: string) {
  if (!valid.test(name) || (move !== undefined && (kind !== 'module' || !valid.test(move)))) throw new Error('Invalid declaration name.')
  const symbol = binding(name)
  const key = kind === 'model' ? 'models' : 'modules'
  const file = kind === 'model' ? `models/${name}.ts` : `modules/${name}/index.ts`
  const directories = file.split('/').slice(0, -1)
  const placement = declarationPlacement(file)!
  const target = join(root, file)
  const config = join(root, 'app.config.ts')
  const source = await existing(config)
  if (!source) throw new Error('Missing configuration.')
  const specifier = `./${file.slice(0, -3)}.js`
  const imported = `import ${symbol} from '${specifier}'`
  const model = move && binding(move)
  const content = kind === 'model'
    ? `import { Model } from 'aonida'\nimport { text } from 'aonida/fields'\n\nexport default Model({ name: '${name}', schema: { title: text({ required: true }) } })\n`
    : `import { Module } from 'aonida'\n${move ? `import ${model} from '../../models/${move}.js'\n` : ''}\nexport default Module({ name: '${name}', inheritDefaults: true, models: [${model ?? ''}] })\n`
  async function checkDirectories(create: boolean) {
    let dir = root
    for (const part of directories) {
      dir = join(dir, part)
      if (create) await mkdir(dir).catch(error => { if (error.code !== 'EEXIST') throw error })
      const info = await lstat(dir).catch(error => { if (error.code !== 'ENOENT') throw error })
      if (info && !info.isDirectory()) throw new Error('Unsafe declaration directory.')
    }
  }
  await checkDirectories(false)
  const current = await existing(target)
  const snippet = { imported, registration: `${key}: [${symbol}]`, removeRootModel: model }
  function plan(status: 'new' | 'resume' | 'created' | 'manual' | 'unchanged' | 'conflict') {
    const config = 'app.config.ts'
    const declaration = current === undefined ? 'new' : current === content ? 'unchanged' : 'conflict'
    const registration = declaration === 'conflict' || status === 'unchanged' ? 'unchanged'
      : status === 'manual' || status === 'conflict' ? status : 'update'
    return {
      status, file, config, binding: symbol, owner: placement.owner, placement, content, ...snippet,
      files: [{ path: file, status: declaration }, { path: config, status: registration }] as const,
    }
  }
  if (current !== undefined) {
    try {
      if (current === content && registered(source, key, symbol, specifier)) return plan('unchanged')
      // A model extracted into a module is no longer imported by the root.
      // Without proving module ownership, never offer to register that model again.
      if (kind === 'model' && literalConfig(source)?.config.properties.some(property =>
        property.type === 'Property' && property.key.type === 'Identifier' && property.key.name === 'modules' &&
        (property.value.type !== 'ArrayExpression' || property.value.elements.length > 0))) {
        return plan('conflict')
      }
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
    }
    if (current !== content || source.includes(specifier)) return plan('conflict')
  }
  async function modelSource() {
    if (!move) return ''
    const directory = join(root, 'models')
    if (!(await lstat(directory)).isDirectory()) throw new Error('Unsafe model directory.')
    const declaration = await existing(join(directory, move + '.ts'))
    if (!declaration) throw new Error('Missing model declaration.')
    return declaration
  }
  let change: ReturnType<typeof registration>
  try {
    const collision = await registeredName(root, source, key, name)
    if (collision) return plan('conflict')
    const original = move && literalConfig(source)?.tree.body.find(node =>
      node.type === 'ImportDeclaration' && node.source.value === `./models/${move}.js` &&
      node.specifiers.length === 1 && node.specifiers[0]?.type === 'ImportDefaultSpecifier' &&
      node.specifiers[0].local.name === model)
    if (collision === false && (!move || original)) {
      change = registration(source, key, symbol, model)
      if (change && original && model && change.edits.every(edit => edit.start >= original.end)) {
        const { start, end } = original
        const after = source.slice(end).match(/^\r?\n/)?.[0] ?? ''
        const withoutImport = change.source.slice(0, start) + change.source.slice(end + after.length)
        if (!/\/\*|\/\//.test(source.slice(start, end)) && !new RegExp(`\\b${model}\\b`).test(withoutImport)) {
          change.edits.push({ start, end: end + after.length, text: '' })
          change.source = withoutImport
        }
      }
      if (change) parse(imported + '\n' + change.source, { ecmaVersion: 'latest', sourceType: 'module' })
    }
  } catch { change = undefined }
  if (!change || symbol === model) return plan(current === undefined ? 'manual' : 'conflict')
  const edits = [...change.edits, { start: 0, end: 0, text: imported + '\n' }]
    .sort((a, b) => b.start - a.start || b.end - a.end)
  const updated = edits.reduce((text, edit) => text.slice(0, edit.start) + edit.text + text.slice(edit.end), source)
  if (updated !== imported + '\n' + change.source) throw new Error('Ambiguous configuration edits.')
  const movedSource = await modelSource()
  const revision = createHash('sha256').update(JSON.stringify([source, content, movedSource, current, edits])).digest('hex')
  if (apply === undefined) return { ...plan(current === undefined ? 'new' : 'resume'), edits, revision }
  if (apply !== revision) throw new Error('Stale preview.')
  await checkDirectories(true)
  const temporary = config + '.' + randomUUID()
  const mode = (await lstat(config)).mode & 0o777
  await writeFile(temporary, updated, { flag: 'wx', mode })
  try {
    if (current === undefined) await writeFile(target, content, { flag: 'wx' })
    if (await existing(target) !== content) throw new Error('Declaration changed during generation.')
    if (await existing(config) !== source || await modelSource() !== movedSource) throw new Error('Configuration changed during generation.')
    await rename(temporary, config)
  } finally {
    await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error })
  }
  return plan('created')
}
