import { describe, expect, test } from 'vite-plus/test'
import { createModuleLifecycle } from './module-lifecycle.js'
import { resolveModules } from '../models/registry.js'
import type { Module } from '../models/types.js'
import type { App } from './instance.js'

describe('module lifecycle', () => {
  test('starts in dependency order and disposes resources in reverse order exactly once', async () => {
    const calls: string[] = []
    const controller = new AbortController()
    const app = {} as App
    const modules = resolveModules([
      {
        name: 'feature',
        modules: { required: ['base'] },
        setup: () => {
          calls.push('start:feature')
          return async () => {
            calls.push('close:feature')
          }
        },
        subscriptions: [
          () => {
            calls.push('subscribe:feature')
            return () => {
              calls.push('unsubscribe:feature')
            }
          },
        ],
      },
      {
        name: 'base',
        setup: ({ app: actualApp, signal }) => {
          expect(actualApp).not.toBe(app)
          expect(() => actualApp.modules.has("feature")).toThrow(/must declare/)
          expect(signal).toBe(controller.signal)
          calls.push('start:base')
          return () => {
            calls.push('close:base')
          }
        },
      },
    ] satisfies readonly Module[])
    const { initialize, close } = createModuleLifecycle()
    await initialize(modules, app, controller.signal)

    const first = close()
    expect(close()).toBe(first)
    await first
    expect(calls).toEqual([
      'start:base',
      'start:feature',
      'subscribe:feature',
      'unsubscribe:feature',
      'close:feature',
      'close:base',
    ])
  })

  test('continues past failed disposers and reports every failure once', async () => {
    const calls: string[] = []
    const unsubscribe = new Error('unsubscribe failed')
    const dispose = new Error('dispose failed')
    const lifecycle = createModuleLifecycle()
    await lifecycle.initialize(
      [
        { name: 'empty' },
        { name: 'base', setup: () => () => { calls.push('base') } },
        {
          name: 'feature',
          setup: () => async () => {
            calls.push('dispose')
            throw dispose
          },
          subscriptions: [
            () => undefined,
            () => () => {
              calls.push('unsubscribe')
              throw unsubscribe
            },
          ],
        },
      ],
      {} as App,
      new AbortController().signal,
    )
    const closing = lifecycle.close()
    await expect(closing).rejects.toMatchObject({ errors: [unsubscribe, dispose] })
    expect(lifecycle.close()).toBe(closing)
    expect(calls).toEqual(['unsubscribe', 'dispose', 'base'])
  })

  test('cleans initialized modules when a later setup fails', async () => {
    const calls: string[] = []
    const startupError = new Error('failed to start')
    let fail = true
    const modules = [
      {
        name: 'base',
        setup: () => () => {
          calls.push('close:base')
        },
      },
      {
        name: 'middle',
        modules: { required: ['base'] },
        setup: (context: { onDispose(dispose: () => void): void }) => {
          context.onDispose(() => {
            calls.push('close:middle')
          })
          if (fail) throw startupError
        },
      },
      { name: 'later', modules: { required: ['middle'] }, setup: () => { calls.push('start:later') } },
    ] satisfies readonly Module[]
    const failed = createModuleLifecycle()
    await expect(failed.initialize(modules, {} as App, new AbortController().signal)).rejects.toBe(startupError)
    expect(calls).toEqual([])
    const closing = failed.close()
    expect(failed.close()).toBe(closing)
    await closing
    expect(calls).toEqual(['close:middle', 'close:base'])

    fail = false
    const recovered = createModuleLifecycle()
    await recovered.initialize(modules, {} as App, new AbortController().signal)
    await recovered.close()
    expect(calls).toEqual(['close:middle', 'close:base', 'start:later', 'close:middle', 'close:base'])
  })

  test('reports setup contract violations and still releases earlier resources', async () => {
    const calls: string[] = []
    const lifecycle = createModuleLifecycle()
    await expect(
      lifecycle.initialize(
        [
          {
            name: 'base',
            setup: () => () => {
              calls.push('close:base')
            },
          },
          { name: 'feature', modules: { required: ['base'] }, setup: (() => 42) as never },
        ],
        {} as App,
        new AbortController().signal,
      ),
    ).rejects.toThrow('must return a disposer')
    expect(calls).toEqual([])
    await lifecycle.close()
    expect(calls).toEqual(['close:base'])
  })
})
