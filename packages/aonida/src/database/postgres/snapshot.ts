import type { DatabaseConnectionContext } from '../types.js'

// Only the owner of a read-only repeatable-read transaction may install this
// scope. Values are raw storage records. Callers must still evaluate access
// and computed fields for every use, including hits.
export async function readSnapshot<T>(
  connection: DatabaseConnectionContext,
  read: (documents: DatabaseConnectionContext) => Promise<T>,
): Promise<T> {
  // One ordinary page of dependencies, with a separate serialized byte budget.
  const maxEntries = 100
  const maxBytes = 2 * 1024 * 1024
  let entries = 0
  let bytes = 0
  let closed = false
  const clear: (() => void)[] = []

  function memo<Args extends unknown[], Value>(
    load: (...args: Args) => Promise<Value>,
    identity: (...args: Args) => string,
  ) {
    const reads = new Map<string, Promise<Value>>()
    clear.push(() => reads.clear())
    return async (...args: Args): Promise<Value> => {
      if (closed) throw new Error('Document snapshot has ended.')
      const key = identity(...args)
      const pending = reads.get(key)
      if (pending) return structuredClone(await pending)
      if (entries >= maxEntries || bytes >= maxBytes) return load(...args)
      entries++
      const result = load(...args).then((value) => {
        const size = Buffer.byteLength(JSON.stringify(value)) + Buffer.byteLength(key)
        if (bytes + size <= maxBytes) bytes += size
        else {
          reads.delete(key)
          entries--
        }
        return value
      })
      reads.set(key, result)
      try {
        return structuredClone(await result)
      } catch (error) {
        if (reads.delete(key)) entries--
        throw error
      }
    }
  }

  try {
    // makeOperations creates this repository for this transaction alone.
    // The document methods close over the same instance as locale resolution.
    const locales = connection.localization
    if (locales) locales.read = memo(locales.read.bind(locales), () => 'locales')
    return await read({
      ...connection,
      getDocument: memo(
        (input: Parameters<DatabaseConnectionContext['getDocument']>[0]) =>
          connection.getDocument({ ...input }),
        (input) => JSON.stringify([input.model, input.id, input.stage]),
      ),
      getDocumentWithLocale: memo(
        (input: Parameters<DatabaseConnectionContext['getDocumentWithLocale']>[0]) =>
          connection.getDocumentWithLocale({ ...input }),
        (input) => JSON.stringify([input.model, input.id, input.locale, input.stage]),
      ),
    })
  } finally {
    closed = true
    for (const dispose of clear) dispose()
  }
}
