// bun tooling/maintainers/migrate-models.mjs [--write] file...
// Edit spans, never re-print the source. Ambiguous changes need an owner review.
import ts from 'typescript'
import { readFileSync, writeFileSync } from 'node:fs'

export function migrate(source, file = 'model.ts') {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const edits = []
  const review = []
  const names = new Map()
  const replace = (start, end, value) => edits.push({ start, end, value })
  const change = (node, value) => replace(node.getStart(tree), node.end, value)
  const warn = (node, reason) => review.push(file + ':' + (tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1) + ' ' + reason)
  const property = (obj, key) => obj.properties.find(p => p.name?.getText(tree) === key)
  for (const stmt of tree.statements) {
    if (!ts.isImportDeclaration(stmt) || !/aonida|declarations|\/fields/.test(stmt.moduleSpecifier.text)) continue
    const bindings = stmt.importClause?.namedBindings
    if (!bindings || !ts.isNamedImports(bindings)) continue
    for (const item of bindings.elements) {
      const current = item.propertyName ?? item.name
      names.set(item.name.text, current.text)
      if (current.text === 'reference') change(current, 'relationship')
    }
  }
  function visit(node) {
    if (ts.isCallExpression(node)) {
      let fn = names.get(node.expression.getText(tree))
      let [arg, options] = node.arguments
      if (ts.isPropertyAccessExpression(node.expression) && names.get(node.expression.expression.getText(tree)) === 'Model' &&
        ['singleton','collection'].includes(node.expression.name.text)) {
        if (!arg || !ts.isObjectLiteralExpression(arg)) return warn(node,'Review dynamic Model options')
        if (node.expression.name.text === 'singleton') replace(arg.getStart(tree)+1,arg.getStart(tree)+1,' singleton: true,')
        change(node.expression, node.expression.expression.getText(tree))
        fn = 'Model'
        warn(node,'Materialize old optional fields and effective localization before upgrading')
      }
      if (fn === 'reference') {
        if (!arg || options && !ts.isObjectLiteralExpression(options)) return warn(node,'Review dynamic reference')
        if (node.expression.getText(tree) === 'reference') change(node.expression,'relationship')
        replace(arg.getStart(tree),arg.getStart(tree),'{ model: ')
        if (!options) replace(arg.end,arg.end,' }')
        else {
          replace(options.getStart(tree),options.getStart(tree)+1,'')
          const many = property(options,'many')
          if (many) change(many.name,'multiple')
          arg = options
        }
      }
      if (fn && arg && ts.isObjectLiteralExpression(arg)) {
        const rename = (old, key) => {
          const p = property(arg,old)
          if (p) change(p.name,ts.isShorthandPropertyAssignment(p) ? key+': '+old : key)
        }
        if (fn === 'Model') {
          rename('fields','schema')
          const indexes = property(arg,'indexes')?.initializer
          if (indexes && ts.isArrayLiteralExpression(indexes)) for (const item of indexes.elements) {
            if (!ts.isObjectLiteralExpression(item)) { warn(item,'Dynamic index'); continue }
            const keys = property(item,'fields')
            if (keys) change(keys.name,'on')
          }
          if (/\binterval\s*:/.test(arg.getText(tree))) warn(node,'Choose autosave debounce and maxWait for continuous input')
        } else if (['array','group','reference','relationship'].includes(fn)) rename('fields','schema')
        if (fn === 'slug' && (property(arg,'from') || property(arg,'source'))) warn(node,'Review persisted slug modes before choosing computed.resolve')
        if (fn !== 'Model') rename('defaultValue','default')
        const rule = property(arg,'validate')
        const text = rule?.initializer?.getText(tree) ?? ''
        const staticRule = /^z => z((?:\.(?:max|min)\(\d+\))*)(\.(?:nullish|optional|nullable)\(\))?$/.exec(text)
        if (staticRule && (staticRule[1] || staticRule[2]) && (!staticRule[1] || ['text','textarea','number','integer'].includes(fn))) {
          let end = rule.end
          if (source[end] === ',') end++
          replace(rule.getStart(tree),end,'')
          replace(node.end,node.end,staticRule[1]+(staticRule[2] ?? ''))
        } else if (/^z =>/.test(text)) change(rule.initializer.parameters[0], '({ schema: z })')
        else if (/^\(\w+,/.test(text)) warn(rule,'Review contextual validator and transforms')
        const required = property(arg,'required')
        if (required && /^(true|false)$/.test(required.initializer?.getText(tree))) {
          replace(required.getStart(tree),required.end + Number(source[required.end] === ','),'')
          if (required.initializer.getText(tree) === 'false') replace(node.end,node.end,'.optional()')
        }
      }
    }
    ts.forEachChild(node,visit)
  }
  visit(tree)
  for (const {start,end,value} of edits.sort((a,b)=>b.start-a.start)) source = source.slice(0,start)+value+source.slice(end)
  return {source,review}
}

if (import.meta.main) {
  const write = process.argv.includes('--write')
  for (const file of process.argv.slice(2).filter(s=>s !== '--write')) {
    const input = readFileSync(file,'utf8')
    const result = migrate(input,file)
    if (result.review.length) { console.warn(result.review.join('\n')); process.exitCode = 1 }
    if (input === result.source) continue
    console.log(file)
    if (write && !result.review.length) writeFileSync(file,result.source)
    else process.exitCode = 1
  }
}
