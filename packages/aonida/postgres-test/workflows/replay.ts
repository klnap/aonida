import { authorizeAccess } from 'aonida'
import type { Actor, Operation } from 'aonida'
import type { TestSQL } from '../../../../tooling/testing/postgres/support.js'
import { checkpoint, type Host } from './checkpoint.js'
import type { Step, Steps, Workflow } from './contracts.js'

export async function journal(sql: TestSQL) {
  await sql.unsafe(`CREATE TABLE probe_command (
    seq bigint GENERATED ALWAYS AS IDENTITY, run text, path text, position integer, key text UNIQUE,
    spec jsonb NOT NULL, entered boolean DEFAULT false, result jsonb, PRIMARY KEY (run, path, position)
  )`)
}

type Context = { host: Host; actor: Actor; sql: TestSQL }
type Branch = (step: Steps) => Promise<unknown>

// One replay driver per run in this experiment. Only local Operations exercise concurrent writers.
export async function replay<I, O>(context: Context, run: string, workflow: Workflow<string, I, O>,
  value: I, manifest = 'build-1'): Promise<O> {
  const { host, actor, sql } = context
  async function frame<T>(path: string[], body: (step: Steps) => Promise<T>): Promise<T> {
    let position = 0
    async function record(label: string, spec: unknown) {
      const key = JSON.stringify([run, ...path, label])
      const index = position++
      const scope = JSON.stringify(path)
      const json = JSON.stringify(spec)
      const [row] = await sql`INSERT INTO probe_command(run, path, position, key, spec)
        VALUES (${run}, ${scope}, ${index}, ${key}, ${json}::jsonb)
        ON CONFLICT (run,path,position) DO UPDATE SET key = excluded.key
          WHERE probe_command.spec = excluded.spec AND probe_command.key = excluded.key
        RETURNING result, result IS NOT NULL AS done`
      if (!row) throw new Error('incompatible history')
      return { key, done: row.done, result: row.result }
    }
    const steps: Steps = {
      async run<A, B, C>(label: string, action: Operation<A, B> | Step<A, B>, input: A, options?: {
        compensate: Operation<C, unknown>; prepare: (output: B, input: A) => C
      }): Promise<B> {
        const mode = 'mode' in action ? action.mode : 'local'
        const command = await record(label, { mode, name: action.name, input, undo: options?.compensate.name })
        const key = command.key
        if (!('mode' in action)) {
          const [receipt] = await sql`SELECT output FROM probe_receipt WHERE key=${key}`
          if (receipt) return receipt.output as B
          return checkpoint(host, actor, key, action, input, options ? {
            prepare: output => options.compensate.input.parse(options.prepare(output, input)),
          } : {})
        }
        if (options) throw new Error('Only local compensation is probed')
        if (command.done) return command.result as B
        const parsed = action.input.parse(input)
        if (mode === 'external') {
          const entered = await sql`UPDATE probe_command SET entered=true WHERE key=${key} AND NOT entered RETURNING key`
          if (!entered.length) throw new Error('reconciliation required')
        }
        const output = action.output.parse(await action.run({ input: parsed, key, signal: new AbortController().signal }))
        await sql`UPDATE probe_command SET result=${JSON.stringify(output)}::jsonb WHERE key=${key}`
        return output
      },
      async workflow<A, B>(label: string, child: Workflow<string, A, B>, childInput: A) {
        await record(label, { child: child.name, version: child.version, childInput })
        return invoke([...path, label], child, childInput)
      },
      async parallel<T extends readonly unknown[]>(label: string, branches: { [K in keyof T]: (branch: Steps) => Promise<T[K]> }) {
        if (branches.length > 4) throw new Error('fixture fan-out limit')
        await record(label, { parallel: branches.length })
        const results = await Promise.allSettled(branches.map((branch: Branch, i) => frame([...path, label, String(i)], branch)))
        const failure = results.find(item => item.status === 'rejected')
        if (failure) throw failure.reason
        return results.map(item => (item as PromiseFulfilledResult<unknown>).value) as unknown as T
      },
      async sleep() { throw new Error('See waiting experiment') },
      async waitForEvent() { throw new Error('See waiting experiment') },
    }
    const result = await body(steps)
    await record('$return', { result })
    return result
  }
  async function invoke<A, B>(path: string[], definition: Workflow<string, A, B>, raw: A): Promise<B> {
    const input = definition.input.parse(raw)
    await host.runRequest(actor, 'local-api', current => {
      if (!current || !authorizeAccess(current, definition.access, {}).allowed) throw new Error('workflow denied')
    })
    return frame(path, async step => {
      const result = await definition.run({ input, step })
      return definition.output ? definition.output.parse(result) : result
    })
  }
  // Pin the start request and dependency revision before any new effects.
  const start = JSON.stringify({ name: workflow.name, version: workflow.version, manifest, value, actor: actor.id })
  const inserted = await sql`INSERT INTO probe_command(run,path,position,key,spec)
    VALUES (${run}, '', -1, ${JSON.stringify([run])}, ${start}::jsonb)
    ON CONFLICT (run,path,position) DO UPDATE SET key = excluded.key WHERE probe_command.spec=excluded.spec RETURNING key`
  if (!inserted.length) throw new Error('conflicting start or version')
  return invoke([], workflow, value)
}

// Reverse admission is a reverse topological order for the structured fork/join fixture.
// Only the registered release Operation is accepted. Completed releases have their own receipts.
export async function compensate({ host, actor, sql }: Context, run: string, release: Operation<any, unknown>) {
  const pending = await sql`SELECT c.key, r.compensation FROM probe_command c JOIN probe_receipt r USING(key)
    WHERE c.run=${run} AND c.spec->>'undo'=${release.name}
      AND NOT EXISTS (SELECT 1 FROM probe_receipt undo WHERE undo.key='undo:' || c.key)
    ORDER BY c.seq DESC`
  for (const row of pending) {
    await checkpoint(host, actor, 'undo:' + row.key, release, row.compensation)
  }
}
