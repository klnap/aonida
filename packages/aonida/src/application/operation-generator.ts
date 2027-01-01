import { parse } from 'acorn'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const validName = /^[a-z][A-Za-z0-9]{0,62}$/
const validPermission = /^[a-z][a-z0-9]*(?::[a-z][A-Za-z0-9]*)$/

function existing(path: string) {
  return lstat(path)
    .then(async (info) => {
      if (!info.isFile()) throw new Error('Unsafe operation target.')
      return readFile(path, 'utf8')
    })
    .catch((error) => {
      if (error.code === 'ENOENT') return undefined
      throw error
    })
}

function moduleDeclaration(source: string, owner: string) {
  const tree = parse(source, { ecmaVersion: 'latest', sourceType: 'module' })
  const statement = tree.body.find((item) => item.type === 'ExportDefaultDeclaration')
  const call = statement?.declaration
  if (
    call?.type !== 'CallExpression' ||
    call.callee.type !== 'Identifier' ||
    call.callee.name !== 'Module'
  )
    return
  const calleeName = call.callee.name
  const moduleImports = tree.body.filter((item) =>
    item.type === 'ImportDeclaration' && item.source.value === 'aonida' && item.specifiers.some((specifier) =>
      specifier.type === 'ImportSpecifier' && specifier.imported.type === 'Identifier' &&
      specifier.imported.name === 'Module' && specifier.local.name === calleeName))
  if (moduleImports.length !== 1) return
  const declaration = call.arguments[0]
  if (
    declaration?.type !== 'ObjectExpression' ||
    declaration.properties.some(
      (p) => p.type !== 'Property' || p.computed || p.key.type !== 'Identifier',
    )
  )
    return
  const names = declaration.properties.filter(
    (p) => p.type === 'Property' && p.key.type === 'Identifier' && p.key.name === 'name',
  )
  if (names.length !== 1) return
  const name = names[0]
  if (name?.type !== 'Property' || name.value.type !== 'Literal' || name.value.value !== owner)
    return
  const operations = declaration.properties.filter(
    (p) => p.type === 'Property' && p.key.type === 'Identifier' && p.key.name === 'operations',
  )
  if (operations.length > 1) return
  return { tree, declaration, operations: operations[0] }
}

function addRegistration(
  source: string,
  owner: string,
  symbol: string,
  specifier: string,
  action: string,
) {
  const parsed = moduleDeclaration(source, owner)
  if (!parsed) return
  const imports = parsed.tree.body.filter(
    (item) => item.type === 'ImportDeclaration' && item.source.value === specifier,
  )
  if (imports.length > 1) return
  if (imports.length) {
    const node = imports[0]!
    if (node.type !== 'ImportDeclaration') return
    if (
      node.specifiers.length !== 1 ||
      node.specifiers[0]?.type !== 'ImportDefaultSpecifier' ||
      node.specifiers[0].local.name !== symbol
    )
      return
  }
  const operations = parsed.operations
  let operationEdit: { start: number; end: number; text: string } | undefined
  if (operations) {
    if (
      operations.type !== 'Property' ||
      operations.value.type !== 'ArrayExpression' ||
      operations.value.elements.some((item) => item?.type !== 'Identifier')
    )
      return
    const matches = operations.value.elements.filter((item) => item?.type === 'Identifier' && item.name === symbol)
    if (matches.length > 1) return
    if (matches.length === 0) {
      const start = operations.value.start + 1
      operationEdit = {
        start,
        end: start,
        text: symbol + (operations.value.elements.length ? ', ' : ''),
      }
    }
  }
  const permissionProperties = parsed.declaration.properties.filter((item) =>
    item.type === 'Property' && item.key.type === 'Identifier' && item.key.name === 'permissions')
  if (permissionProperties.length > 1) return
  const permissionProperty = permissionProperties[0]
  let permissionEdit: { start: number; end: number; text: string } | undefined
  if (permissionProperty) {
    if (
      permissionProperty.type !== 'Property' ||
      permissionProperty.value.type !== 'ObjectExpression' ||
      permissionProperty.value.properties.some(
        (item) => item.type !== 'Property' || item.computed || item.key.type !== 'Identifier',
      )
    )
      return
    const permissionEntries = permissionProperty.value.properties.filter((item) =>
      item.type === 'Property' && item.key.type === 'Identifier' && item.key.name === action)
    if (permissionEntries.length > 1) return
    if (permissionEntries.length === 0) {
      const start = permissionProperty.value.start + 1
      permissionEdit = {
        start,
        end: start,
        text: `${action}: 'Run operation'${permissionProperty.value.properties.length ? ', ' : ''}`,
      }
    }
  }
  const newProperties = [
    ...(!operations ? [`operations: [${symbol}]`] : []),
    ...(!permissionProperty ? [`permissions: { ${action}: 'Run operation' }`] : []),
  ]
  const propertyEdits = [operationEdit, permissionEdit].filter(
    (edit): edit is NonNullable<typeof edit> => !!edit,
  )
  if (newProperties.length) propertyEdits.push({
    start: parsed.declaration.start + 1,
    end: parsed.declaration.start + 1,
    text: ` ${newProperties.join(', ')},${/\s/.test(source[parsed.declaration.start + 1] ?? '') ? '' : ' '}`,
  })
  let updated = source
  for (const edit of propertyEdits.sort((a, b) => b.start - a.start))
    updated = updated.slice(0, edit.start) + edit.text + updated.slice(edit.end)
  const importEdit = imports.length
    ? []
    : [{ start: 0, end: 0, text: `import ${symbol} from '${specifier}'\n` }]
  for (const edit of importEdit)
    updated = updated.slice(0, edit.start) + edit.text + updated.slice(edit.end)
  try { parse(updated, { ecmaVersion: 'latest', sourceType: 'module' }) }
  catch { return }
  const edits = [...importEdit, ...propertyEdits]
  return { source: updated, edits }
}

function template(owner: string, name: string, permission: string) {
  const operationName = `${owner}.${name}`
  const operation = `import { Operation } from 'aonida'\nimport { z } from 'zod'\n\nexport default Operation.mutation({\n  name: '${operationName}',\n  input: z.object({ id: z.string().min(1) }),\n  access: { permission: '${permission}' },\n  run: ({ input }) => ({ accepted: true, id: input.id }),\n})\n`
  const test = `import assert from 'node:assert/strict'\nimport { test } from 'node:test'\nimport { authorizeAccess } from 'aonida'\nimport operation from './${name}.js'\n\nconst unauthorized = {\n  type: 'user', id: 'user:reader', name: 'Reader', email: 'reader@example.test',\n  superAdmin: false, permissions: [],\n} as const\nconst authorized = { ...unauthorized, permissions: ['${permission}'] } as const\n\ntest('${operationName} validates input and denies ungranted callers', () => {\n  assert.equal(operation.name, '${operationName}')\n  assert.equal(operation.access.permission, '${permission}')\n  assert.deepEqual(operation.input.parse({ id: 'record-1' }), { id: 'record-1' })\n  assert.throws(() => operation.input.parse({ id: '' }))\n  assert.equal(authorizeAccess(unauthorized, operation.access, {}).allowed, false)\n  assert.equal(authorizeAccess(authorized, operation.access, {}).allowed, true)\n})\n`
  return { operation, test }
}

/** Preview a permission-scoped operation and its test, then apply only the unchanged reviewed revision. */
export async function generateOperation(
  root: string,
  owner: string,
  name: string,
  permission: string,
  apply?: string,
) {
  if (
    !validName.test(owner) ||
    !validName.test(name) ||
    !validPermission.test(permission) ||
    !permission.startsWith(owner + ':')
  )
    throw new Error('Invalid operation owner, name or permission.')
  const directory = join(root, 'modules', owner)
  const operationsDirectory = join(directory, 'operations')
  for (const path of [join(root, 'modules'), directory, operationsDirectory]) {
    const info = await lstat(path).catch((error) =>
      error.code === 'ENOENT' ? undefined : Promise.reject(error),
    )
    if (info && !info.isDirectory()) throw new Error('Unsafe operation directory.')
  }
  const modulePath = join(directory, 'index.ts')
  const operationPath = join(operationsDirectory, `${name}.ts`)
  const testPath = join(operationsDirectory, `${name}.test.ts`)
  const moduleSource = await existing(modulePath)
  if (moduleSource === undefined) throw new Error('Missing module declaration.')
  const { operation, test } = template(owner, name, permission)
  const currentOperation = await existing(operationPath)
  const currentTest = await existing(testPath)
  const imported = `./operations/${name}.js`
  let registration
  try {
    registration = addRegistration(
      moduleSource,
      owner,
      name[0]!.toUpperCase() + name.slice(1),
      imported,
      permission.slice(owner.length + 1),
    )
  } catch {
    registration = undefined
  }
  const status =
    (currentOperation !== undefined && currentOperation !== operation) ||
    (currentTest !== undefined && currentTest !== test)
      ? 'conflict'
      : !registration
        ? 'manual'
        : currentOperation === operation && currentTest === test && registration.edits.length === 0
          ? 'unchanged'
          : 'new'
  const updatedModule = registration?.source ?? moduleSource
  const files = [
    {
      path: `modules/${owner}/operations/${name}.ts`,
      status:
        currentOperation === undefined
          ? 'new'
          : currentOperation === operation
            ? 'unchanged'
            : 'conflict',
      content: operation,
    },
    {
      path: `modules/${owner}/operations/${name}.test.ts`,
      status: currentTest === undefined ? 'new' : currentTest === test ? 'unchanged' : 'conflict',
      content: test,
    },
    {
      path: `modules/${owner}/index.ts`,
      status: registration?.edits.length ? 'update' : registration ? 'unchanged' : status,
      content: updatedModule,
    },
  ] as const
  const revision = createHash('sha256')
    .update(JSON.stringify([moduleSource, currentOperation, currentTest, operation, test]))
    .digest('hex')
  const result = {
    status,
    owner,
    name: `${owner}.${name}`,
    permission,
    files,
    ...(registration ? { edits: registration.edits } : {}),
  }
  if (status === 'conflict' || status === 'manual') return result
  if (apply === undefined) return { ...result, revision }
  if (apply !== revision) throw new Error('Stale operation preview.')
  for (const path of [join(root, 'modules'), directory, operationsDirectory])
    await mkdir(path).catch((error) => {
      if (error.code !== 'EEXIST') throw error
    })
  for (const path of [join(root, 'modules'), directory, operationsDirectory]) {
    const info = await lstat(path)
    if (!info.isDirectory()) throw new Error('Unsafe operation directory.')
  }
  if (currentOperation === undefined) await writeFile(operationPath, operation, { flag: 'wx' })
  if (currentTest === undefined) await writeFile(testPath, test, { flag: 'wx' })
  if (
    (await existing(modulePath)) !== moduleSource ||
    (await existing(operationPath)) !== operation ||
    (await existing(testPath)) !== test
  )
    throw new Error('Operation changed during generation.')
  if (registration?.edits.length) {
    const temporary = `${modulePath}.${randomUUID()}`
    const mode = (await lstat(modulePath)).mode & 0o777
    await writeFile(temporary, updatedModule, { flag: 'wx', mode })
    try {
      if ((await existing(modulePath)) !== moduleSource)
        throw new Error('Module changed during generation.')
      await rename(temporary, modulePath)
    } finally {
      await unlink(temporary).catch((error) => {
        if (error.code !== 'ENOENT') throw error
      })
    }
  }
  return { ...result, status: 'created' }
}
