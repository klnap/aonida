import { parse } from 'acorn'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const validName = /^[a-z][A-Za-z0-9]{0,62}$/

const members = {
  job: {
    collection: 'jobs', directory: 'jobs',
    template: (owner: string, name: string, _symbol: string) => `import { Job } from 'aonida'\nimport { z } from 'zod'\n\nexport default Job({\n  name: '${owner}.${name}',\n  input: z.object({ id: z.string().min(1) }),\n  async run({ input }) {\n    return { completed: true as const, id: input.id }\n  },\n})\n`,
  },
  workflow: {
    collection: 'workflows', directory: 'workflows',
    template: (owner: string, name: string, _symbol: string, permission: string) => `import { Workflow } from 'aonida'\nimport { z } from 'zod'\n\nexport default Workflow({\n  name: '${owner}.${name}',\n  version: 1,\n  input: z.object({ id: z.string().min(1) }),\n  access: { permission: '${permission}' },\n  async run({ input }) {\n    return { completed: true as const, id: input.id }\n  },\n})\n`,
  },
  field: {
    collection: 'fields', directory: 'fields',
    template: (_owner: string, name: string, _symbol: string) => `import { FieldType } from 'aonida'\n\nexport default FieldType({\n  type: '${name}',\n  dataType: 'string',\n  referenceFree: true,\n})\n`,
  },
  email: {
    collection: 'notifications', directory: 'notifications',
    template: (owner: string, name: string, _symbol: string) => `import { createElement } from 'react'\nimport { Notification } from 'aonida/notifications'\nimport { z } from 'zod'\n\nconst input = z.object({ id: z.string().min(1) })\n\nexport default Notification({\n  name: '${owner}.${name.toLowerCase()}',\n  category: '${owner}',\n  channels: ['inApp', 'email'],\n  validate(value): value is { readonly id: string } {\n    return input.safeParse(value).success\n  },\n  messageKey: '${owner}.${name.toLowerCase()}',\n  email: {\n    subject: ({ data }) => '${name}: ' + data.id,\n    render: ({ data }) => createElement('p', null, '${name}: ' + data.id),\n  },\n})\n`,
  },
} as const

const dashboardMembers = {
  page: {
    collection: 'pages', directory: 'pages',
    template: (owner: string, name: string, symbol: string) => `import type { DashboardPage } from 'aonida/dashboard'\n\nfunction ${symbol}Page() {\n  return null\n}\n\nconst page: DashboardPage = {\n  id: '${owner}-${name}',\n  path: '/${owner}/${name}',\n  label: '${name}',\n  component: ${symbol}Page,\n}\n\nexport default page\n`,
  },
  widget: {
    collection: 'widgets', directory: 'widgets',
    template: (owner: string, name: string, symbol: string) => `import type { DashboardInjectionContext, DashboardWidget } from 'aonida/dashboard'\n\nfunction ${symbol}Widget({ context }: { readonly context: DashboardInjectionContext }) {\n  void context\n  return null\n}\n\nconst widget: DashboardWidget<DashboardInjectionContext> = {\n  id: '${owner}-${name}',\n  zone: 'home.main',\n  component: ${symbol}Widget,\n}\n\nexport default widget\n`,
  },
} as const

const providerTemplates = {
  storage: (name: string, symbol: string) => `import type { StorageAdapter } from 'aonida/storage'\n\nconst ${symbol}: StorageAdapter = {\n  id: '${name}',\n  capabilities: {\n    rangeReads: false,\n    directUpload: false,\n    imageTransformations: false,\n    videoTransformations: false,\n    signedDelivery: false,\n  },\n  async put() { throw new Error('Implement storage before activation.') },\n  async get() { throw new Error('Implement storage before activation.') },\n  async stat() { throw new Error('Implement storage before activation.') },\n  async delete() { throw new Error('Implement storage before activation.') },\n}\n\nexport default ${symbol}\n`,
  email: (name: string, symbol: string) => `import type { EmailAdapter } from 'aonida/email'\n\nconst ${symbol}: EmailAdapter = {\n  name: '${name}',\n  delivers: false,\n  async send() { return { accepted: false } },\n}\n\nexport default ${symbol}\n`,
} as const

async function existing(path: string) {
  const info = await lstat(path).catch((error) => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  if (!info) return
  if (!info.isFile()) throw new Error('Unsafe declaration target.')
  return readFile(path, 'utf8')
}

function registration(source: string, owner: string, collection: string, symbol: string, specifier: string, permissionAction?: string) {
  const tree = parse(source, { ecmaVersion: 'latest', sourceType: 'module' })
  const call = tree.body.find((item) => item.type === 'ExportDefaultDeclaration')?.declaration
  if (call?.type !== 'CallExpression' || call.callee.type !== 'Identifier' || call.callee.name !== 'Module' ||
    call.arguments[0]?.type !== 'ObjectExpression') return
  const declaration = call.arguments[0]
  const names = declaration.properties.filter((item) =>
    item.type === 'Property' && item.key.type === 'Identifier' && item.key.name === 'name')
  if (names.length !== 1 || names[0]?.type !== 'Property' || names[0].value.type !== 'Literal' || names[0].value.value !== owner) return
  const moduleImports = tree.body.filter((item) => item.type === 'ImportDeclaration' && item.source.value === 'aonida' &&
    item.specifiers.some((spec) => spec.type === 'ImportSpecifier' && spec.imported.type === 'Identifier' &&
      spec.imported.name === 'Module' && spec.local.name === 'Module'))
  if (moduleImports.length !== 1) return
  const imports = tree.body.filter((item) => item.type === 'ImportDeclaration' && item.source.value === specifier)
  if (imports.length > 1 || imports.some((item) => item.type !== 'ImportDeclaration' || item.specifiers.length !== 1 ||
    item.specifiers[0]?.type !== 'ImportDefaultSpecifier' || item.specifiers[0].local.name !== symbol)) return
  const properties = declaration.properties.filter((item) =>
    item.type === 'Property' && item.key.type === 'Identifier' && item.key.name === collection)
  if (properties.length > 1) return
  const property = properties[0]
  if (property && (property.type !== 'Property' || property.value.type !== 'ArrayExpression' ||
    property.value.elements.some((item) => item?.type !== 'Identifier'))) return
  const registered = property?.type === 'Property' && property.value.type === 'ArrayExpression'
    ? property.value.elements.filter((item) => item?.type === 'Identifier' && item.name === symbol).length : 0
  if (registered > 1) return
  const edits: { start: number; end: number; text: string }[] = []
  let permissionRegistered = permissionAction === undefined
  if (!imports.length) edits.push({ start: 0, end: 0, text: `import ${symbol} from '${specifier}'\n` })
  if (property?.type === 'Property' && property.value.type === 'ArrayExpression' && registered === 0) {
    const start = property.value.start + 1
    edits.push({ start, end: start, text: `${symbol}${property.value.elements.length ? ', ' : ''}` })
  }
  if (!property) {
    const next = source[declaration.start + 1] ?? ''
    edits.push({ start: declaration.start + 1, end: declaration.start + 1,
      text: ` ${collection}: [${symbol}],${/\s/.test(next) ? '' : ' '}` })
  }
  if (permissionAction) {
    const permissionProperties = declaration.properties.filter((item) =>
      item.type === 'Property' && item.key.type === 'Identifier' && item.key.name === 'permissions')
    if (permissionProperties.length > 1) return
    const permissions = permissionProperties[0]
    if (permissions && (permissions.type !== 'Property' || permissions.value.type !== 'ObjectExpression' ||
      permissions.value.properties.some((item) => item.type !== 'Property' || item.computed || item.key.type !== 'Identifier'))) return
    if (permissions?.type === 'Property' && permissions.value.type === 'ObjectExpression') {
      const entries = permissions.value.properties.filter((item) =>
        item.type === 'Property' && item.key.type === 'Identifier' && item.key.name === permissionAction)
      if (entries.length > 1) return
      permissionRegistered = entries.length === 1
      if (entries.length === 0) {
        const start = permissions.value.start + 1
        edits.push({ start, end: start,
          text: `${permissionAction}: 'Run workflow'${permissions.value.properties.length ? ', ' : ''}` })
      }
    } else if (!permissions) {
      const next = source[declaration.start + 1] ?? ''
      edits.push({ start: declaration.start + 1, end: declaration.start + 1,
        text: ` permissions: { ${permissionAction}: 'Run workflow' },${/\s/.test(next) ? '' : ' '}` })
    }
  }
  const updated = [...edits].sort((a, b) => b.start - a.start).reduce((text, edit) =>
    text.slice(0, edit.start) + edit.text + text.slice(edit.end), source)
  try { parse(updated, { ecmaVersion: 'latest', sourceType: 'module' }) }
  catch { return }
  return { updated, edits, registered: registered === 1 && imports.length === 1 && permissionRegistered }
}

function dashboardRegistration(source: string, owner: string, collection: string, symbol: string, specifier: string) {
  const tree = parse(source, { ecmaVersion: 'latest', sourceType: 'module' })
  const call = tree.body.find((item) => item.type === 'ExportDefaultDeclaration')?.declaration
  if (call?.type !== 'CallExpression' || call.callee.type !== 'Identifier' || call.callee.name !== 'DashboardExtension' ||
    call.arguments[0]?.type !== 'ObjectExpression') return
  const declaration = call.arguments[0]
  const id = declaration.properties.filter((item) => item.type === 'Property' && item.key.type === 'Identifier' && item.key.name === 'id')
  if (id.length !== 1 || id[0]?.type !== 'Property' || id[0].value.type !== 'Literal' || id[0].value.value !== owner) return
  const extensionImports = tree.body.filter((item) => item.type === 'ImportDeclaration' && item.specifiers.some((spec) =>
    spec.type === 'ImportSpecifier' && spec.imported.type === 'Identifier' && spec.imported.name === 'DashboardExtension' &&
    spec.local.name === 'DashboardExtension'))
  if (extensionImports.length !== 1) return
  const imports = tree.body.filter((item) => item.type === 'ImportDeclaration' && item.source.value === specifier)
  if (imports.length > 1 || imports.some((item) => item.type !== 'ImportDeclaration' || item.specifiers.length !== 1 ||
    item.specifiers[0]?.type !== 'ImportDefaultSpecifier' || item.specifiers[0].local.name !== symbol)) return
  const ownerProperties = declaration.properties.filter((item) => item.type === 'Property' && item.key.type === 'Identifier' && item.key.name === 'module')
  if (ownerProperties.length > 1 || (ownerProperties.length === 1 && (ownerProperties[0]?.type !== 'Property' || ownerProperties[0].value.type !== 'Literal' || ownerProperties[0].value.value !== owner))) return
  const properties = declaration.properties.filter((item) => item.type === 'Property' && item.key.type === 'Identifier' && item.key.name === collection)
  if (properties.length > 1) return
  const property = properties[0]
  if (property && (property.type !== 'Property' || property.value.type !== 'ArrayExpression' ||
    property.value.elements.some((item) => item?.type !== 'Identifier'))) return
  const registered = property?.type === 'Property' && property.value.type === 'ArrayExpression'
    ? property.value.elements.filter((item) => item?.type === 'Identifier' && item.name === symbol).length : 0
  if (registered > 1) return
  const edits: { start: number; end: number; text: string }[] = []
  if (!imports.length) edits.push({ start: 0, end: 0, text: `import ${symbol} from '${specifier}'\n` })
  if (property?.type === 'Property' && property.value.type === 'ArrayExpression' && registered === 0) {
    const start = property.value.start + 1
    edits.push({ start, end: start, text: `${symbol}${property.value.elements.length ? ', ' : ''}` })
  }
  if (!property) {
    const start = declaration.start + 1
    edits.push({ start, end: start, text: ` ${collection}: [${symbol}],${/\s/.test(source[start] ?? '') ? '' : ' '}` })
  }
  if (ownerProperties.length === 0) {
    const start = declaration.start + 1
    edits.push({ start, end: start, text: ` module: '${owner}',${/\s/.test(source[start] ?? '') ? '' : ' '}` })
  }
  const updated = [...edits].sort((a, b) => b.start - a.start).reduce((text, edit) => text.slice(0, edit.start) + edit.text + text.slice(edit.end), source)
  try { parse(updated, { ecmaVersion: 'latest', sourceType: 'module' }) }
  catch { return }
  return { updated, edits, registered: registered === 1 && imports.length === 1 && ownerProperties.length === 1 }
}

function providerRegistration(source: string, kind: keyof typeof providerTemplates, name: string, symbol: string, specifier: string) {
  const tree = parse(source, { ecmaVersion: 'latest', sourceType: 'module' })
  const call = tree.body.find((item) => item.type === 'ExportDefaultDeclaration')?.declaration
  if (call?.type !== 'CallExpression' || call.callee.type !== 'Identifier' || call.callee.name !== 'Config' ||
    call.arguments[0]?.type !== 'ObjectExpression') return
  const config = call.arguments[0]
  if (config.properties.some((item) => item.type !== 'Property' || item.computed || item.key.type !== 'Identifier')) return
  const configImport = tree.body.some((item) => item.type === 'ImportDeclaration' && item.source.value === 'aonida' && item.specifiers.some((spec) =>
    spec.type === 'ImportSpecifier' && spec.imported.type === 'Identifier' && spec.imported.name === 'Config' && spec.local.name === 'Config'))
  if (!configImport) return
  const imports = tree.body.filter((item) => item.type === 'ImportDeclaration' && item.source.value === specifier)
  if (imports.length > 1 || imports.some((item) => item.type !== 'ImportDeclaration' || item.specifiers.length !== 1 ||
    item.specifiers[0]?.type !== 'ImportDefaultSpecifier' || item.specifiers[0].local.name !== symbol)) return
  const providers = config.properties.filter((item) => item.type === 'Property' && item.key.type === 'Identifier' && item.key.name === 'providers')
  if (providers.length > 1) return
  const providersProperty = providers[0]
  if (providersProperty && (providersProperty.type !== 'Property' || providersProperty.value.type !== 'ObjectExpression' ||
    providersProperty.value.properties.some((item) => item.type !== 'Property' || item.computed || item.key.type !== 'Identifier'))) return
  const providerObject = providersProperty?.type === 'Property' && providersProperty.value.type === 'ObjectExpression'
    ? providersProperty.value : undefined
  const selected = providerObject?.properties.filter((item) => item.type === 'Property' && item.key.type === 'Identifier' && item.key.name === kind) ?? []
  if (selected.length > 1) return
  const edits: { start: number; end: number; text: string }[] = []
  let registered = false
  if (kind === 'email') {
    const email = selected[0]
    if (email?.type === 'Property') {
      registered = email.value.type === 'Identifier' && email.value.name === symbol
      if (!registered) return
    } else if (providerObject) {
      const start = providerObject.start + 1
      edits.push({ start, end: start, text: ` email: ${symbol},${/\s/.test(source[start] ?? '') ? '' : ' '}` })
    }
  } else {
    const storage = selected[0]
    if (storage?.type === 'Property' && storage.value.type === 'ObjectExpression') {
      const entries = storage.value.properties.filter((item) => item.type === 'Property' && item.key.type === 'Identifier' && item.key.name === name)
      if (entries.length > 1) return
      const entry = entries[0]
      if (entry?.type === 'Property') {
        registered = entry.value.type === 'Identifier' && entry.value.name === symbol
        if (!registered) return
      } else {
        const start = storage.value.start + 1
        edits.push({ start, end: start, text: ` ${name}: ${symbol},${/\s/.test(source[start] ?? '') ? '' : ' '}` })
      }
    } else if (storage) return
    else if (providerObject) {
      const start = providerObject.start + 1
      edits.push({ start, end: start, text: ` storage: { ${name}: ${symbol} },${/\s/.test(source[start] ?? '') ? '' : ' '}` })
    }
  }
  if (!providerObject) {
    const start = config.start + 1
    edits.push({ start, end: start, text: kind === 'email'
      ? ` providers: { email: ${symbol} },${/\s/.test(source[start] ?? '') ? '' : ' '}`
      : ` providers: { storage: { ${name}: ${symbol} } },${/\s/.test(source[start] ?? '') ? '' : ' '}` })
  }
  if (!imports.length) edits.push({ start: 0, end: 0, text: `import ${symbol} from '${specifier}'\n` })
  const updated = [...edits].sort((a, b) => b.start - a.start).reduce((text, edit) => text.slice(0, edit.start) + edit.text + text.slice(edit.end), source)
  try { parse(updated, { ecmaVersion: 'latest', sourceType: 'module' }) }
  catch { return }
  const registeredNow = registered || (!providerObject && edits.some((edit) => edit.text.includes(symbol)))
  return { updated, edits, registered: registeredNow }
}

/** Preview or apply one typed module member and its static registration. */
export async function generateModuleMember(
  root: string,
  kind: keyof typeof members,
  owner: string,
  name: string,
  permission?: string,
  apply?: string,
) {
  if (!validName.test(owner) || !validName.test(name) ||
    (kind === 'workflow' && (!permission || !permission.startsWith(owner + ':') || !/^[a-z][A-Za-z0-9]*$/.test(permission.slice(owner.length + 1)))))
    throw new Error('Invalid declaration name or permission.')
  const config = members[kind]
  const symbol = name[0]!.toUpperCase() + name.slice(1)
  const directory = join(root, 'modules', owner)
  const targetDirectory = join(directory, config.directory)
  for (const path of [join(root, 'modules'), directory, targetDirectory]) {
    const info = await lstat(path).catch((error) => error.code === 'ENOENT' ? undefined : Promise.reject(error))
    if (info && !info.isDirectory()) throw new Error('Unsafe declaration directory.')
  }
  const modulePath = join(directory, 'index.ts')
  const file = `modules/${owner}/${config.directory}/${name}.ts`
  const target = join(root, file)
  const moduleSource = await existing(modulePath)
  if (moduleSource === undefined) throw new Error('Missing owning module.')
  const current = await existing(target)
  let content: string
  if (kind === 'workflow') content = members.workflow.template(owner, name, symbol, permission!)
  else if (kind === 'job') content = members.job.template(owner, name, symbol)
  else if (kind === 'field') content = members.field.template(owner, name, symbol)
  else content = members.email.template(owner, name, symbol)
  const specifier = `./${config.directory}/${name}.js`
  let change
  try { change = registration(moduleSource, owner, config.collection, symbol, specifier,
    kind === 'workflow' ? permission!.slice(owner.length + 1) : undefined) }
  catch { change = undefined }
  const conflict = current !== undefined && current !== content
  const status = conflict ? 'conflict' : !change ? 'manual' : current === content && change.registered ? 'unchanged' : current === undefined ? 'new' : 'resume'
  const files = [
    { path: file, status: current === undefined ? 'new' : current === content ? 'unchanged' : 'conflict', content },
    { path: `modules/${owner}/index.ts`, status: change?.edits.length ? 'update' : change ? 'unchanged' : 'manual', content: change?.updated ?? moduleSource },
  ] as const
  const revision = createHash('sha256').update(JSON.stringify([moduleSource, current, content, change?.edits])).digest('hex')
  const result = { status, owner, name: `${owner}.${name}`, files, ...(change ? { edits: change.edits, revision } : {}) }
  if (status === 'manual' || status === 'conflict') return result
  if (status === 'unchanged') return result
  if (apply === undefined) return result
  if (apply !== revision) throw new Error('Stale preview.')
  if (!change) throw new Error('Registration changed during generation.')
  for (const path of [join(root, 'modules'), directory, targetDirectory])
    await mkdir(path).catch((error) => { if (error.code !== 'EEXIST') throw error })
  for (const path of [join(root, 'modules'), directory, targetDirectory])
    if (!(await lstat(path)).isDirectory()) throw new Error('Unsafe declaration directory.')
  if (await existing(modulePath) !== moduleSource || await existing(target) !== current) throw new Error('Stale preview.')
  if (current === undefined) await writeFile(target, content, { flag: 'wx' })
  const temporary = `${modulePath}.${randomUUID()}`
  try {
    await writeFile(temporary, change.updated, { flag: 'wx', mode: (await lstat(modulePath)).mode & 0o777 })
    if (await existing(modulePath) !== moduleSource) throw new Error('Module changed during generation.')
    await rename(temporary, modulePath)
  } finally {
    await unlink(temporary).catch((error) => { if (error.code !== 'ENOENT') throw error })
  }
  return { ...result, status: 'created' }
}

/** Preview or apply one page or widget inside an owner's browser extension. */
export async function generateDashboardMember(
  root: string,
  kind: keyof typeof dashboardMembers,
  owner: string,
  name: string,
  apply?: string,
) {
  if (!validName.test(owner) || !validName.test(name)) throw new Error('Invalid Dashboard owner or name.')
  const config = dashboardMembers[kind]
  const symbol = name[0]!.toUpperCase() + name.slice(1)
  const modulesDirectory = join(root, 'modules')
  const ownerDirectory = join(modulesDirectory, owner)
  const dashboardDirectory = join(ownerDirectory, 'dashboard')
  const targetDirectory = join(dashboardDirectory, config.directory)
  for (const path of [modulesDirectory, ownerDirectory, dashboardDirectory, targetDirectory]) {
    const info = await lstat(path).catch((error) => error.code === 'ENOENT' ? undefined : Promise.reject(error))
    if (info && !info.isDirectory()) throw new Error('Unsafe Dashboard declaration directory.')
  }
  const ownerSource = await existing(join(ownerDirectory, 'index.ts'))
  if (ownerSource === undefined) throw new Error('Missing owning module.')
  const dashboardPath = join(dashboardDirectory, 'index.tsx')
  const targetPath = join(targetDirectory, `${name}.tsx`)
  const dashboardSource = await existing(dashboardPath)
  const current = await existing(targetPath)
  const content = config.template(owner, name, symbol)
  const specifier = `./${config.directory}/${name}.js`
  const base = dashboardSource ?? `import { DashboardExtension } from 'aonida/dashboard/extensions/dashboard-actions.js'\n\nexport default DashboardExtension({ id: '${owner}' })\n`
  let change
  try { change = dashboardRegistration(base, owner, config.collection, symbol, specifier) }
  catch { change = undefined }
  const conflict = current !== undefined && current !== content
  const status = conflict ? 'conflict' : !change ? 'manual' : current === content && change.registered ? 'unchanged' : current === undefined ? 'new' : 'resume'
  const revision = createHash('sha256').update(JSON.stringify([ownerSource, dashboardSource, current, content, change?.edits])).digest('hex')
  const result = {
    status,
    owner,
    name: `${owner}.${name}`,
    files: [
      { path: `modules/${owner}/dashboard/${config.directory}/${name}.tsx`, status: current === undefined ? 'new' : current === content ? 'unchanged' : 'conflict', content },
      { path: `modules/${owner}/dashboard/index.tsx`, status: change?.edits.length ? 'update' : change ? 'unchanged' : 'manual', content: change?.updated ?? dashboardSource ?? base },
    ],
    ...(change ? { edits: change.edits, revision } : {}),
  }
  if (status === 'conflict' || status === 'manual' || status === 'unchanged' || apply === undefined) return result
  if (apply !== revision || !change) throw new Error('Stale Dashboard preview.')
  for (const path of [modulesDirectory, ownerDirectory, dashboardDirectory, targetDirectory])
    await mkdir(path).catch((error) => { if (error.code !== 'EEXIST') throw error })
  if (await existing(join(ownerDirectory, 'index.ts')) !== ownerSource || await existing(dashboardPath) !== dashboardSource || await existing(targetPath) !== current)
    throw new Error('Dashboard changed during generation.')
  if (current === undefined) await writeFile(targetPath, content, { flag: 'wx' })
  const temporary = `${dashboardPath}.${randomUUID()}`
  try {
    await writeFile(temporary, change.updated, { flag: 'wx', mode: dashboardSource === undefined ? 0o644 : (await lstat(dashboardPath)).mode & 0o777 })
    if (await existing(dashboardPath) !== dashboardSource) throw new Error('Dashboard registration changed during generation.')
    await rename(temporary, dashboardPath)
  } finally {
    await unlink(temporary).catch((error) => { if (error.code !== 'ENOENT') throw error })
  }
  return { ...result, status: 'created' }
}

/** Preview or create a typed provider adapter without activating delivery or storage. */
export async function generateProvider(root: string, kind: keyof typeof providerTemplates, name: string, apply?: string) {
  if (!validName.test(name)) throw new Error('Invalid provider name.')
  const directory = join(root, 'providers')
  const targetPath = join(directory, `${name}.ts`)
  const directoryInfo = await lstat(directory).catch((error) => error.code === 'ENOENT' ? undefined : Promise.reject(error))
  if (directoryInfo && !directoryInfo.isDirectory()) throw new Error('Unsafe provider directory.')
  const symbol = `${name[0]!.toUpperCase()}${name.slice(1)}Provider`
  const content = providerTemplates[kind](name, symbol)
  const current = await existing(targetPath)
  const configPath = join(root, 'app.config.ts')
  const configSource = await existing(configPath)
  let change
  if (configSource !== undefined) {
    try { change = providerRegistration(configSource, kind, name, symbol, `./providers/${name}.js`) }
    catch { change = undefined }
  }
  const fileStatus = current === undefined ? 'new' : current === content ? 'unchanged' : 'conflict'
  const status = fileStatus === 'unchanged' && change?.edits.length ? 'resume' : fileStatus
  const revision = createHash('sha256').update(JSON.stringify([current, content, configSource, change?.edits])).digest('hex')
  const result = {
    status,
    owner: name,
    kind,
    registration: change
      ? { status: change.edits.length ? 'update' : 'unchanged', guidance: 'Review the exact app.config.ts registration edit.' }
      : { status: 'manual', guidance: `Import the provider from './providers/${name}.js' and configure it explicitly in app.config.ts.` },
    files: [
      { path: `providers/${name}.ts`, status: fileStatus, content },
      ...(change ? [{ path: 'app.config.ts', status: change.edits.length ? 'update' : 'unchanged' }] : []),
    ],
    ...(change ? { edits: change.edits } : {}),
    revision,
  }
  if (status === 'conflict' || status === 'unchanged' || apply === undefined) return result
  if (apply !== revision) throw new Error('Stale provider preview.')
  if (directoryInfo === undefined)
    await mkdir(directory).catch((error) => { if (error.code !== 'EEXIST') throw error })
  if (!(await lstat(directory)).isDirectory()) throw new Error('Unsafe provider directory.')
  if (await existing(targetPath) !== current || await existing(configPath) !== configSource) throw new Error('Provider changed during generation.')
  if (current === undefined) await writeFile(targetPath, content, { flag: 'wx' })
  if (change?.edits.length) {
    const temporary = `${configPath}.${randomUUID()}`
    try {
      await writeFile(temporary, change.updated, { flag: 'wx', mode: (await lstat(configPath)).mode & 0o777 })
      if (await existing(configPath) !== configSource) throw new Error('Application configuration changed during generation.')
      await rename(temporary, configPath)
    } finally {
      await unlink(temporary).catch((error) => { if (error.code !== 'ENOENT') throw error })
    }
  }
  return { ...result, status: 'created' }
}

/** Preview or create a focused test beside an application's module declaration. */
export async function generateModuleTest(root: string, owner: string, apply?: string) {
  if (!validName.test(owner)) throw new Error('Invalid module name.')
  const modulesInfo = await lstat(join(root, 'modules')).catch((error) => error.code === 'ENOENT' ? undefined : Promise.reject(error))
  if (!modulesInfo?.isDirectory()) throw new Error('Missing safe modules directory.')
  const directory = join(root, 'modules', owner)
  const modulePath = join(directory, 'index.ts')
  const targetPath = join(directory, 'index.test.ts')
  const directoryInfo = await lstat(directory).catch((error) => error.code === 'ENOENT' ? undefined : Promise.reject(error))
  if (!directoryInfo?.isDirectory()) throw new Error('Missing owning module.')
  const moduleSource = await existing(modulePath)
  if (moduleSource === undefined) throw new Error('Missing module declaration.')
  const content = `import assert from 'node:assert/strict'\nimport { test } from 'node:test'\nimport module from './index.js'\n\ntest('${owner} module keeps its declared owner identity', () => {\n  assert.equal(module.name, '${owner}')\n})\n`
  const current = await existing(targetPath)
  const status = current === undefined ? 'new' : current === content ? 'unchanged' : 'conflict'
  const revision = createHash('sha256').update(JSON.stringify([moduleSource, current, content])).digest('hex')
  const result = {
    status,
    owner,
    files: [
      { path: `modules/${owner}/index.test.ts`, status, content },
      { path: `modules/${owner}/index.ts`, status: 'unchanged', content: moduleSource },
    ],
    revision,
  }
  if (status === 'conflict' || status === 'unchanged' || apply === undefined) return result
  if (apply !== revision) throw new Error('Stale test preview.')
  if (await existing(modulePath) !== moduleSource || await existing(targetPath) !== current)
    throw new Error('Module changed during test generation.')
  await writeFile(targetPath, content, { flag: 'wx' })
  return { ...result, status: 'created' }
}
