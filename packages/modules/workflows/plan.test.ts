import { expect, test } from 'vite-plus/test'
import { z } from 'zod'
import { plan } from './plan.js'
import { defineStep, defineWorkflow } from './contracts.js'
import { Incompatible, type Run } from './journal.js'

test('planning bounds independent branches, replays results and refuses altered prefixes', async () => {
  const action = defineStep({ name: 'probe.send', mode: 'external', input: z.number(), output: z.number(),
    async run() { throw new Error('must never enter') } })
  const definition = defineWorkflow({ name: 'probe.test', access: { permission: 'documents:read' },
    version: 1, input: z.number(), async run({ input, step }) {
      return step.parallel('items', [branch => branch.run('x',action,input), branch => branch.run('x',action,2)])
    } })
  const run = { commands: [], input: 1 } as unknown as Run
  const inspect = (flow = definition) => plan(run,flow,{ operation() { throw Error() }, child() {}, signal() {} },new AbortController().signal)
  const { tasks } = await inspect()
  expect(tasks.map(task => task.input)).toEqual([1,2])
  for (const task of tasks) Object.assign(task.command,{ done: true, result: task.input })
  expect(await inspect()).toEqual({ tasks: [], output: [1,2] })
  run.input = 3
  await expect(inspect()).rejects.toThrow(Incompatible)
  await expect(inspect({ ...definition, async run() { return [1,2] } })).rejects.toThrow(Incompatible)
  await expect(inspect({ ...definition, async run({ step }) {
    try { await step.sleep('trap',100) } catch { return [1,2] }
    return [1,2]
  } })).rejects.toThrow(Incompatible)
})
