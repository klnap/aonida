import { expect, test } from 'vite-plus/test'
import { createExecutionScope } from './scope.js'

test('background work drops request state and restores it after asynchronous failure', async () => {
  const scope = createExecutionScope<Request>()
  const request = new Request('https://example.test')
  await scope.run(request, async () => {
    await expect(scope.outside(async () => {
      await Promise.resolve()
      expect(scope.entered()).toBe(false)
      expect(scope.current()).toBeUndefined()
      throw Error('background failed')
    })).rejects.toThrow('background failed')
    expect(scope.current()).toBe(request)
  })
  expect(scope.entered()).toBe(false)
})

test('detached continuations retain only an expired marker after a failing execution', async () => {
  const scope = createExecutionScope<Request>()
  const gate = Promise.withResolvers<void>()
  let late!: Promise<unknown>
  await expect(scope.run(new Request('https://example.test'), async () => {
    late = gate.promise.then(() => [scope.entered(), scope.current()])
    throw Error('request failed')
  })).rejects.toThrow('request failed')
  gate.resolve()
  expect(await late).toEqual([true, undefined])
})
