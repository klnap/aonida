import { AsyncLocalStorage } from 'node:async_hooks'
import { OperationError } from '../errors.js'
import type { App } from './instance.js'

const initialized = new Set<App>()
const closing = new WeakSet<App>()
interface Frame {
  binding?: { root: App; view: App; valid: (() => boolean) | undefined; parent: Frame | undefined }
}
const current = new AsyncLocalStorage<Frame>()

export function activate(app: App) {
  if (!closing.has(app)) initialized.add(app)
}

export function deactivate(app: App) {
  initialized.delete(app)
  closing.add(app)
}

// Leave a tombstone in detached continuations, without retaining either view.
export function withinApp<T>(root: App, work: () => T, view?: App, valid?: () => boolean): T {
  const outer = current.getStore()
  const parent = outer?.binding?.root === root ? outer : undefined
  const frame: Frame = {
    binding: { root, view: view ?? parent?.binding?.view ?? root, valid, parent },
  }
  return current.run(frame, () => {
    const expire = () => {
      delete frame.binding
    }
    let pending = false
    try {
      const result = work()
      if (result instanceof Promise) {
        pending = true
        void result.then(expire, expire)
      }
      return result
    } finally {
      if (!pending) expire()
    }
  })
}

function active(frame: Frame): boolean {
  for (let cursor: Frame | undefined = frame; cursor; cursor = cursor.binding.parent) {
    if (!cursor.binding || cursor.binding.valid?.() === false) return false
  }
  return true
}

export function resolveApp(service: string): App {
  const frame = current.getStore()
  if (frame) {
    const binding = frame.binding
    if (!binding || !active(frame))
      throw new OperationError(
        'INVALID_OPERATION',
        `Cannot resolve ${service}. The execution has expired.`,
      )
    if (closing.has(binding.root))
      throw new OperationError(
        'INVALID_OPERATION',
        `Cannot resolve ${service}. The application is closing or closed.`,
      )
    return binding.view
  }
  if (initialized.size !== 1)
    throw new OperationError(
      'INVALID_OPERATION',
      `Cannot resolve ${service}. ` +
        (initialized.size
          ? 'Multiple applications are active. Use an explicit instance or request scope.'
          : 'No initialized application. Await createApp before using runtime services.'),
    )
  return initialized.values().next().value!
}

/** Internal caller check for captured module methods and transaction capabilities. */
export function executionView(root: App): App | undefined {
  const frame = current.getStore()
  if (!frame) return undefined
  if (!frame.binding || !active(frame) || frame.binding.root !== root)
    throw new OperationError('INVALID_OPERATION', 'The execution has expired or belongs to another application.')
  return frame.binding.view
}
