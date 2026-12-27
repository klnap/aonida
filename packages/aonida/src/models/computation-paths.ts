import type { CompiledField } from './schema.js'
import type { ComputationExpression } from './types.js'

export function findFieldPath(fields: readonly CompiledField[], path: string): CompiledField | undefined {
  let candidates = fields, result: CompiledField | undefined
  for (const part of path.split('.')) {
    if (!/^[A-Za-z][A-Za-z0-9]*$/.test(part)) return
    result = candidates.find(field => field.name === part)
    if (!result) return
    candidates = result.fields ?? []
  }
  return result
}

export function expressionFieldPaths(expression: ComputationExpression): string[] {
  switch (expression.op) {
    case 'field': return [expression.path]
    case 'lookup': case 'aggregate': return [expression.relation]
    case 'concat': case 'coalesce': case 'and': case 'or': return expression.values.flatMap(expressionFieldPaths)
    case 'add': case 'subtract': case 'multiply': case 'divide': case 'equal': case 'notEqual': case 'lessThan': case 'lessThanOrEqual': case 'greaterThan': case 'greaterThanOrEqual': return [...expressionFieldPaths(expression.left), ...expressionFieldPaths(expression.right)]
    case 'not': return expressionFieldPaths(expression.value)
    case 'if': return [...expressionFieldPaths(expression.condition), ...expressionFieldPaths(expression.then), ...expressionFieldPaths(expression.else)]
    default: return []
  }
}

/** Checks the complete local dependency chain before granting a derived field. */
export function canReadLocalComputation(fields: readonly CompiledField[], field: CompiledField, canReadField: (path: string) => boolean): boolean {
  const visited = new Set<string>()
  const check = (candidate: CompiledField): boolean => {
    if (!candidate.expression || visited.has(candidate.path)) return true
    visited.add(candidate.path)
    return expressionFieldPaths(candidate.expression).every(path => {
      const dependency = findFieldPath(fields, path)
      // Related records need a separate model, field and record decision.
      return dependency !== undefined && dependency.type !== 'relationship' && canReadField(path) &&
        (dependency.type !== 'array' && dependency.type !== 'blocks') && check(dependency)
    })
  }
  return check(field)
}
