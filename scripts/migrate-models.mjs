import ts from 'typescript'
import { readFileSync, writeFileSync } from 'node:fs'

// Only rewrite imported factories in source code. Fail closed on dynamic shapes.
function migrate(path, source) {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true)
  if (file.parseDiagnostics.length)
    throw new Error(path + ' contains syntax errors. Fix them before migration.')
  const edits = []
  const helpers = new Map()
  const models = new Set()
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement)) continue
    const bindings = statement.importClause?.namedBindings
    if (!bindings || !ts.isNamedImports(bindings)) continue
    for (const item of bindings.elements) {
      const original = (item.propertyName ?? item.name).text
      if (statement.moduleSpecifier.text === 'aonida' && original === 'Model')
        models.add(item.name.text)
      if (statement.moduleSpecifier.text === 'aonida/fields') helpers.set(item.name.text, original)
    }
  }
  function review(node) {
    const { line } = file.getLineAndCharacterOfPosition(node.getStart())
    throw new Error(
      path + ':' + (line + 1) + ' needs manual migration. Preserve field requiredness explicitly.',
    )
  }
  function insert(index, value) {
    edits.push([index, index, value])
  }
  function property(object, key) {
    if (!object || !ts.isObjectLiteralExpression(object)) review(object ?? file)
    if (
      object.properties.some(
        (item) => ts.isSpreadAssignment(item) || !item.name || ts.isComputedPropertyName(item.name),
      )
    )
      review(object)
    return object.properties.find((p) => p.name.text === key)
  }
  function preserve(map) {
    if (!map || !ts.isObjectLiteralExpression(map)) review(map ?? file)
    for (const entry of map.properties) {
      const call = entry.initializer
      if (!call || !ts.isCallExpression(call)) review(entry)
      const factory = helpers.get(call.expression.getText())
      if (!factory) review(call)
      if (['identifier', 'computed', 'generated'].includes(factory)) continue
      const offset = factory === 'reference' ? 1 : 0
      if (call.arguments.length > offset + 1 || call.arguments.length < offset) review(call)
      const options = call.arguments[offset]
      if (!options) {
        insert(
          call.end - 1,
          (offset && !call.arguments.hasTrailingComma ? ', ' : '') + '{ required: false }',
        )
        continue
      }
      if (!property(options, 'required')) insert(options.getStart() + 1, ' required: false,')
      const nested = property(options, 'fields')
      if (nested) preserve(nested.initializer)
      const blocks = property(options, 'blocks')
      if (blocks) {
        if (!ts.isArrayLiteralExpression(blocks.initializer)) review(blocks)
        for (const block of blocks.initializer.elements) {
          if (!ts.isStringLiteral(block)) preserve(property(block, 'fields')?.initializer ?? block)
        }
      }
    }
  }
  function visit(node) {
    if (
      ts.isPropertyAccessExpression(node) &&
      models.has(node.expression.getText()) &&
      ['collection', 'singleton'].includes(node.name.text)
    ) {
      if (!ts.isCallExpression(node.parent)) review(node)
      const options = node.parent.arguments[0]
      const fields = property(options, 'fields')
      if (
        !fields?.initializer ||
        property(options, 'singleton') ||
        property(options, 'schema') ||
        node.parent.arguments.length !== 1
      )
        review(node)
      edits.push(
        [node.expression.end, node.end, ''],
        [fields.name.getStart(), fields.name.end, 'schema'],
      )
      if (node.name.text === 'singleton') insert(options.getStart() + 1, ' singleton: true,')
      preserve(fields.initializer)
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  for (const [from, to, value] of edits.sort(([a], [b]) => b - a))
    source = source.slice(0, from) + value + source.slice(to)
  return source
}

const migrations = process.argv.slice(2).map((path) => {
  const source = readFileSync(path, 'utf8')
  return { path, source, result: migrate(path, source) }
})
for (const { path, source, result } of migrations)
  if (result !== source) writeFileSync(path, result)
