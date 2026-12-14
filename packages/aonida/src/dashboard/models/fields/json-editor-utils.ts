export type JsonEditorDiagnostic = {
  readonly position: number
  readonly line: number
  readonly column: number
}

export type JsonEditorParseResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly diagnostic: JsonEditorDiagnostic }

export function parseJsonEditorText(source: string): JsonEditorParseResult {
  try {
    return { ok: true, value: JSON.parse(source) as unknown }
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    const position = errorPosition(message, source)
    const before = source.slice(0, position)
    const line = before.split('\n').length
    const lastLineBreak = before.lastIndexOf('\n')
    return { ok: false, diagnostic: { position, line, column: position - lastLineBreak } }
  }
}

export function formatJsonEditorText(source: string, indentation: number | null): string | undefined {
  const parsed = parseJsonEditorText(source)
  if (!parsed.ok) return undefined
  return indentation === null ? JSON.stringify(parsed.value) : JSON.stringify(parsed.value, null, indentation)
}

function errorPosition(message: string, source: string): number {
  const position = /\bposition\s+(\d+)\b/i.exec(message)?.[1]
  if (position !== undefined) return Math.min(Number(position), source.length)
  const location = /\bline\s+(\d+)\s+column\s+(\d+)\b/i.exec(message)
  if (location) {
    const line = Number(location[1])
    const column = Number(location[2])
    if (line > 0 && column > 0) {
      const lines = source.split('\n')
      const preceding = lines.slice(0, line - 1).reduce((length, part) => length + part.length + 1, 0)
      return Math.min(preceding + column - 1, source.length)
    }
  }
  return source.length
}
