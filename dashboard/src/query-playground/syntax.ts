import { parseExpressionAt, tokenizer } from 'acorn'
import type { Node, Token, Comment } from 'acorn'

export const SOURCE_BYTES = 65536
export const VARIABLES_BYTES = 16384
export const bytes = (value: string) => new TextEncoder().encode(value).length
const unsafe = new Set(['__proto__', 'prototype', 'constructor'])
const variable = /^[A-Za-z_][A-Za-z0-9_]*$/

export class QuerySyntaxError extends Error {
  constructor(readonly code: 'syntax' | 'literal' | 'duplicate' | 'variable' | 'limit' | 'object', readonly position = 0, readonly editor: 'query' | 'variables' = 'query') {
    super(code)
  }
}

type Literal = null | boolean | number | string | Literal[] | { [key: string]: Literal }
type Ast = Node & { type: string; value?: unknown; raw?: string; name?: string; properties?: Ast[]; elements?: (Ast | null)[]; key?: Ast; computed?: boolean; kind?: string; method?: boolean; shorthand?: boolean; operator?: string; argument?: Ast }
const options = { ecmaVersion: 2020 as const, preserveParens: true }
export function scan(source: string, editor: 'query' | 'variables', comments?: Comment[]): Token[] {
  if (bytes(source) > (editor === 'query' ? SOURCE_BYTES : VARIABLES_BYTES)) throw new QuerySyntaxError('limit', 0, editor)
  const reader = tokenizer(source, { ...options, ...(comments ? { onComment: comments } : {}) })
  const tokens: Token[] = []
  let depth = 0
  for (;;) {
    const token = reader.getToken()
    if (token.type.label === 'eof') return tokens
    if (!['{', '}', '[', ']', ':', ',', 'string', 'num', 'name', 'true', 'false', 'null', '+/-'].includes(token.type.label) && !token.type.keyword || tokens.length >= 4000) {
      throw new QuerySyntaxError(tokens.length >= 4000 ? 'limit' : 'literal', token.start, editor)
    }
    if (token.type.label === '{' || token.type.label === '[') depth++
    if (token.type.label === '}' || token.type.label === ']') depth--
    if (depth > 24 || depth < 0 || token.type.label === '+/-' && tokens.at(-1)?.type.label === '+/-') throw new QuerySyntaxError('limit', token.start, editor)
    tokens.push(token)
  }
}

function read(source: string, editor: 'query' | 'variables', variables?: Record<string, Literal>): Record<string, Literal> {
  const fail = (code: QuerySyntaxError['code'], at = 0): never => { throw new QuerySyntaxError(code, at, editor) }
  try {
    const tokens = scan(source, editor)
    const ast = parseExpressionAt(source, 0, options) as Ast
    if (ast.type !== 'ObjectExpression' || ast.end !== tokens.at(-1)?.end) fail('object', ast.end)
    let visited = 0
    function value(node: Ast): Literal {
      if (++visited > 1000) fail('limit', node.start)
      if (node.type === 'Literal' && (node.value === null || typeof node.value === 'boolean' || typeof node.value === 'string')) return node.value as Literal
      const numeric = node.type === 'Literal' ? node : node.type === 'UnaryExpression' && node.operator === '-' && node.argument?.type === 'Literal' ? node.argument : undefined
      if (numeric && typeof numeric.value === 'number' && Number.isFinite(numeric.value)) return node === numeric ? numeric.value : -numeric.value
      if (node.type === 'Identifier' && node.name?.startsWith('$')) {
        const name = node.name.slice(1)
        if (variables && variable.test(name) && Object.hasOwn(variables, name)) return variables[name]!
        return fail('variable', node.start)
      }
      if (node.type === 'ArrayExpression') return node.elements!.map(child => child ? value(child) : fail('literal', node.start))
      if (node.type === 'ObjectExpression') {
        const result: Record<string, Literal> = Object.create(null)
        for (const prop of node.properties!) {
          const key = prop.key?.type === 'Identifier' ? prop.key.name : prop.key?.type === 'Literal' ? prop.key.value : undefined
          if (prop.type !== 'Property' || prop.kind !== 'init' || prop.method || prop.computed || prop.shorthand || typeof key !== 'string' || unsafe.has(key)) return fail('literal', prop.start)
          if (Object.hasOwn(result, key)) return fail('duplicate', prop.start)
          result[key] = value((prop as Ast & { value: Ast }).value)
        }
        return result
      }
      return fail('literal', node.start)
    }
    const result = value(ast) as Record<string, Literal>
    if (editor === 'variables' && Object.keys(result).some(name => !variable.test(name))) fail('variable')
    return result
  } catch (error) {
    if (error instanceof QuerySyntaxError) throw error
    throw new QuerySyntaxError('syntax', typeof error === 'object' && error && 'pos' in error ? Number(error.pos) : 0, editor)
  }
}

export function variableNames(source: string): string[] {
  try { return Object.keys(read(source, 'variables')) } catch { return [] }
}

export function parseQuerySource(source: string, variablesSource: string): string {
  const value = read(source, 'query', read(variablesSource, 'variables'))
  let nodes = 0
  function bound(item: Literal, depth: number) {
    if (++nodes > 1000 || depth > 24) throw new QuerySyntaxError('limit')
    if (item !== null && typeof item === 'object') {
      for (const child of Object.values(item)) bound(child, depth + 1)
    }
  }
  bound(value, 0)
  const request = JSON.stringify(value)
  if (bytes(request) > SOURCE_BYTES) throw new QuerySyntaxError('limit')
  return request
}

export function formatQuerySource(source: string, editor: 'query' | 'variables'): string {
  // Format tokens, keeping the spelling of literals and every comment.
  const comments: Comment[] = []
  const tokens = scan(source, editor, comments)
  const items = [...tokens.map(token => ({ ...token, label: token.type.label })), ...comments.map(comment => ({ ...comment, label: 'comment' }))].sort((a, b) => a.start - b.start)
  let depth = 0, output = '', newline = false, previous = ''
  for (const item of items) {
    const close = item.label === '}' || item.label === ']'
    if (close) { depth = Math.max(0, depth - 1); newline = true }
    if (newline && output) output = output.trimEnd() + '\n' + '  '.repeat(depth)
    if (item.label === 'comment' && !newline && output && !/\s$/.test(output)) output += ' '
    const word = (label: string) => !['', '{', '}', '[', ']', ':', ',', '+/-', 'comment'].includes(label)
    if (word(previous) && word(item.label) && !/\s$/.test(output)) output += ' '
    output += source.slice(item.start, item.end)
    previous = item.label
    if (item.label === '{' || item.label === '[') depth++
    if (item.label === ':') output += ' '
    newline = ['{', '[', ',', 'comment'].includes(item.label)
  }
  return output + '\n'
}
