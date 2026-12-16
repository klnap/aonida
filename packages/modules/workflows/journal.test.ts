import { z } from 'zod'
import { test, expect } from 'vite-plus/test'
import { commandKey, digest, encode, failed, Incompatible, mayRetry, recordFailure, schemaIdentity, type Attempt, type Run } from './journal.js'

test('business retries require explicit classification and remaining budget', () => {
  for (const mode of ['local','external','idempotent','event','sleep','frame'] as const) {
    for (const prior of [1,2,3,4]) {
      expect(mayRetry(mode, false, prior)).toBe(false)
      expect(mayRetry(mode, true, prior)).toBe(['local','idempotent'].includes(mode) && prior <= 2)
    }
  }
})
test('journal identities preserve structure and reject invalid keys or lossy snapshots', () => {
  expect(commandKey(['x','y'],'z')).toBe('["x","y","z"]')
  expect(commandKey(['x/y'],'z')).not.toBe(commandKey(['x','y'],'z'))
  for (const label of ['', '$', '$internal', 'a'.repeat(181)]) expect(() => commandKey([],label)).toThrow(Incompatible)
  expect(commandKey(Array(16).fill('c'),'a'.repeat(180))).toBeTruthy()
  expect(() => commandKey(Array(17).fill('c'),'k')).toThrow()
  expect(digest({ b: 0, a: 1 })).toEqual(digest({ a: 1, b: 0 }))
  expect(digest([2,1])).not.toEqual(digest([1,2]))
  expect(encode('é',4)).toBe('"é"')
  expect(() => encode('é',3)).toThrow()
  for (const bad of [NaN, Infinity, undefined, [undefined], { bad: undefined }, new Date(), -0]) expect(() => encode(bad)).toThrow()
})

test('replay compares parser constraints as well as action names', () => {
  expect(schemaIdentity(z.string().min(2),'input')).not.toBe(schemaIdentity(z.string().min(3),'input'))
})

function journal(): Run {
  return { id: 'run',name: 'test',version: 1,manifest: '',input: null,status: 'running',job: 'job',
    grant: { principal: 'actor',permissions: [],roles: [],expires: 1 },commands: [],attempts: [] }
}

test('failure selection ignores settlement order, earlier deliveries and successful siblings', () => {
  const local = { job: 'job',deliveryAttempt: 2,started: 1,outcome: 'rolledBack' } as const
  const deny = 'ACCESS_DENIED', terminal = 'ACTION_FAILED', retry = 'RETRY'
  for (const [left,right,expected,retryable] of [
    [terminal,deny,1,false],[retry,deny,1,true],[retry,terminal,1,false],
    [deny,deny,0,true],[terminal,terminal,0,false],[retry,retry,0,true],
  ] as const) {
    for (const order of [[0,1],[1,0]] as const) {
      const run = journal()
      const siblings: Attempt[] = [{ ...local,key: 'left' },{ ...local,key: 'right' }]
      run.attempts = [
        { ...local,key: 'old',job: 'old',failure: deny },
        { ...local,key: 'old',deliveryAttempt: 1,failure: terminal },
        { ...local,key: 'ok',outcome: 'completed' },...siblings,
      ]
      for (const index of order) recordFailure(run,siblings[index]!,index ? right : left)
      expect(run.error).toEqual({ attempt: 4 + expected,code: expected ? right : left,outcome: 'rolledBack',retryable })
    }
  }
})

test('provider ambiguity is independent of the selected rollback and manual cleanup eligibility', () => {
  const run = journal()
  failed(run,'LIMIT',false,false)
  expect(run.error).toEqual({ code: 'LIMIT',outcome: 'notStarted',retryable: false })
  const remote: Attempt = { key: 'remote',job: 'job',deliveryAttempt: 1,started: 1,outcome: 'unknown' }
  const local: Attempt = { ...remote,key: 'local',outcome: 'rolledBack' }
  run.attempts = [local,remote]
  recordFailure(run,local,'RETRY')
  recordFailure(run,remote,'ACTION_FAILED')
  expect(run.error).toEqual({ attempt: 2,code: 'ACTION_FAILED',outcome: 'unknown',retryable: false })
  failed(run,'ACTION_FAILED',false,false)
  expect(run.error).toEqual({ code: 'ACTION_FAILED',outcome: 'notStarted',retryable: false })
  for (const code of ['ACTION_FAILED','ACCESS_DENIED'] as const) {
    const group = journal()
    const first = { ...remote }, second = { ...local }
    group.attempts = [first,second]
    recordFailure(group,first,code)
    recordFailure(group,second,'ACTION_FAILED')
    expect(group.error).toEqual({ attempt: 2,code: 'ACTION_FAILED',outcome: 'rolledBack',retryable: false })
  }
  run.attempts = [{ ...local }]
  recordFailure(run,run.attempts[0]!,'ACTION_FAILED')
  const rollback = { attempt: 1,code: 'ACTION_FAILED',outcome: 'rolledBack',retryable: false }
  expect(run.error).toEqual(rollback)
  failed(run,'ACTION_FAILED',true,false)
  expect(run).toMatchObject({ error: rollback,status: 'failed',job: null })
  failed(run,'ACTION_FAILED',true,true)
  expect(run).toMatchObject({ error: { ...rollback,retryable: true },status: 'compensationFailed' })
  failed(run,'ACTION_FAILED',false,true)
  expect(run.error).toEqual(rollback)
  failed(run,'ACCESS_DENIED',true,false)
  expect(run.error).toEqual({ code: 'ACCESS_DENIED',outcome: 'notStarted',retryable: true })
  failed(run,'IRREVERSIBLE',false,true)
  expect(run.error).toEqual({ code: 'IRREVERSIBLE',outcome: 'committed',retryable: false })
})
