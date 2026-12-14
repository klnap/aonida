import { describe, expect, test } from 'vite-plus/test'
import { initializeModules } from './module-lifecycle.js'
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
          expect(actualApp).toBe(app)
          expect(signal).toBe(controller.signal)
          calls.push('start:base')
          return () => {
            calls.push('close:base')
          }
        },
      },
    ] satisfies readonly Module[])
    const close = await initializeModules(modules, app, controller.signal)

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

  test('cleans initialized modules when a later setup fails', async () => {
    const calls: string[] = []
    await expect(
      initializeModules(
        [
          {
            name: 'base',
            setup: () => () => {
              calls.push('close:base')
            },
          },
          {
            name: 'feature',
            modules: { required: ['base'] },
            setup: () => {
              throw new Error('failed to start')
            },
          },
        ],
        {} as App,
        new AbortController().signal,
      ),
    ).rejects.toThrow('failed to start')
    expect(calls).toEqual(['close:base'])
  })

  test('reports setup contract violations and still releases earlier resources', async () => {
    const calls: string[] = []
    await expect(
      initializeModules(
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
    expect(calls).toEqual(['close:base'])
  })
})
