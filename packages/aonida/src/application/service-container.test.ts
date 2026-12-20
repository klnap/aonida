import { expect, test } from 'vite-plus/test'
import { asFunction } from 'awilix'
import { createServiceContainer } from './service-container.js'

test('each strict root owns lazy singletons and scopes own their cached services', async () => {
  let opened = 0, closed = 0
  const root = () => createServiceContainer().register({
    resource: asFunction(() => ({ id: ++opened })).singleton().disposer(() => { closed++ }),
    scoped: asFunction(() => ({})).scoped(),
    transient: asFunction(() => ({})).transient(),
  })
  const a = root(), b = root()
  const scope = a.createScope(), other = a.createScope()
  expect(opened).toBe(0)
  expect(scope.cradle.resource).toBe(a.cradle.resource)
  expect(a.cradle.resource).not.toBe(b.cradle.resource)
  expect(scope.cradle.scoped).toBe(scope.cradle.scoped)
  expect(scope.cradle.scoped).not.toBe(other.cradle.scoped)
  expect(scope.cradle.transient).not.toBe(scope.cradle.transient)
  a.register('bad', asFunction(({ scoped }) => scoped).singleton())
  expect(() => a.resolve('bad')).toThrow(/shorter lifetime/)
  a.register('cycle', asFunction(({ cycle }) => cycle))
  expect(() => a.resolve('cycle')).toThrow(/Cyclic/)
  await Promise.all([scope.dispose(), other.dispose()])
  expect(closed).toBe(0)
  await Promise.all([a.dispose(), b.dispose()])
  expect([opened, closed]).toEqual([2, 2])
})
