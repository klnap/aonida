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

const access = { permission: 'documents:read' } as const
const catalog = { operation(): never { throw Error('unexpected') }, child() {}, signal() {} }
const timer = defineWorkflow({ name: 'test.timer',access,version: 1,input: z.number(),
  async run({ input,step }) { await step.sleep('tick',input); return 42 } })
function inspect(run: Run, definition = timer) {
  return plan(run,definition,catalog,new AbortController().signal)
}
function history(input = 1) {
  return { commands: [],input } as unknown as Run
}
test('replay checks position, specification, removal, insertion, duplicate labels and frame returns',async () => {
  const state = history()
  await inspect(state)
  Object.assign(state.commands[0]!,{ done: true,result: null })
  expect(await inspect(state)).toEqual({ tasks: [],output: 42 })
  expect(state.commands.map(c => [c.key,c.position,c.mode])).toEqual([['["tick"]',0,'sleep'],['["$return"]',1,'frame']])
  for (const patch of [{ position: 1 },{ spec: 'other' }]) {
    const altered = structuredClone(state)
    Object.assign(altered.commands[0]!,patch)
    await expect(inspect(altered)).rejects.toThrow(Incompatible)
  }
  for (const run of [
    async () => 42,
    async ({ step }: Parameters<typeof timer.run>[0]) => { await step.sleep('new',1); return 42 },
    async ({ step }: Parameters<typeof timer.run>[0]) => { await step.sleep('tick',1); await step.sleep('tick',1); return 42 },
    async ({ step }: Parameters<typeof timer.run>[0]) => { await step.sleep('tick',1); return 41 },
  ]) await expect(inspect(structuredClone(state),{ ...timer,run })).rejects.toThrow(Incompatible)
  await expect(inspect(history(),{ ...timer,async run({ step }) {
    await step.sleep('$return',1)
    return 42
  } })).rejects.toThrow(Incompatible)
  const signal = AbortSignal.abort()
  await expect(plan(history(),timer,catalog,signal)).rejects.toThrow()
})

test('timer, deadline and command limits include exact endpoints',async () => {
  for (const ms of [1,2592000000]) expect((await inspect(history(ms))).tasks[0]?.wait).toEqual({ ms })
  await expect(inspect(history(NaN))).rejects.toThrow('Expected bounded, lossless JSON.')
  for (const ms of [0,-1,1.5,2592000001]) await expect(inspect(history(ms))).rejects.toThrow('Invalid workflow delay.')
  const provider = { name: 'test.call',input: z.number(),output: z.number(),mode: 'external' as const,async run() { return 1 } }
  for (const timeoutMs of [1,60000]) expect(defineStep({ ...provider,timeoutMs }).timeoutMs).toBe(timeoutMs)
  for (const timeoutMs of [0,1.5,60001]) expect(() => defineStep({ ...provider,timeoutMs })).toThrow()
  const loop = { ...timer,async run({ input,step }: Parameters<typeof timer.run>[0]) {
    for (let i=0;i<input;i++) await step.sleep(String(i),1)
    return 42
  } }
  const run = history(255)
  for (let i=0;i<255;i++) {
    const { tasks } = await inspect(run,loop)
    Object.assign(tasks[0]!.command,{ done: true,result: null })
  }
  const extra = structuredClone(run)
  expect((await inspect(run,loop)).output).toBe(42)
  expect(run.commands).toHaveLength(256)
  extra.input = 256
  const last = await inspect(extra,loop)
  Object.assign(last.tasks[0]!.command,{ done: true,result: null })
  await expect(inspect(extra,loop)).rejects.toThrow(Incompatible)
},20000)

test('parallel admission bounds the whole frontier and protects branch and child identities',async () => {
  const fan = (width: number) => ({ ...timer,async run({ step }: Parameters<typeof timer.run>[0]) {
    await step.parallel('fork',Array.from({ length: width },(_,i) => async (b: typeof step) => {
      await b.sleep('wait',i+1)
    }))
    return 42
  } })
  expect((await inspect(history(),fan(8))).tasks).toHaveLength(8)
  for (const width of [0,9]) await expect(inspect(history(),fan(width))).rejects.toThrow()
  const nested = (width: number, version = 1) => ({ ...timer,async run({ step }: Parameters<typeof timer.run>[0]) {
    await step.parallel('both',[b => b.workflow('a',{ ...fan(width),version },1),b => b.workflow('b',timer,1)])
    return 42
  } })
  const run = history()
  expect((await inspect(run,nested(7))).tasks).toHaveLength(8)
  await expect(inspect(run,nested(7,2))).rejects.toThrow(Incompatible)
  await expect(inspect(history(),nested(8))).rejects.toThrow(Incompatible)
})

test('reconciliation consumes earlier receipts and suspends exactly at each admitted sibling',async () => {
  const flow = { ...timer,async run({ step }: Parameters<typeof timer.run>[0]) {
    await step.sleep('prepare',1)
    await step.parallel('fork',[
      async b => { await b.sleep('first',2); throw Error('after first') },
      b => b.sleep('second',3),
    ])
    return 42
  } }
  const run = history()
  const preparation = await inspect(run,flow)
  Object.assign(preparation.tasks[0]!.command,{ done: true,result: null })
  const fork = await inspect(run,flow)
  Object.assign(fork.tasks[0]!.command,{ done: true,result: null })
  run.status = 'reconcile'
  expect((await inspect(run,flow)).tasks.map(t => t.command.key)).toEqual(['["fork","1","second"]'])
  run.status = 'queued'
  await expect(inspect(run,flow)).rejects.toThrow('after first')
})
