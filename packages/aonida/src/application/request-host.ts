import type { AppConfig } from './config.js'
import { createApp, type ConfiguredApp } from './instance.js'

/** One lazy server application per host. Request identity belongs only to withRequest. */
export function createRequestHost<const C extends AppConfig>(
  config: C,
  options: { readonly root?: string; readonly production?: boolean } = {},
) {
  let startup: Promise<ConfiguredApp<C>> | undefined
  let closing: Promise<void> | undefined

  async function withRequest<T>(request: Request, work: (app: ConfiguredApp<C>) => T | Promise<T>): Promise<T> {
    if (closing) throw new Error('Request host is closed.')
    request.signal.throwIfAborted()
    startup ??= createApp(config, { ...options, startOutboxWorker: false }).catch(error => {
      startup = undefined
      throw error
    })
    const app = await startup
    request.signal.throwIfAborted()
    return app.withRequest(request, () => {
      request.signal.throwIfAborted()
      return work(app)
    })
  }

  function close(): Promise<void> {
    return closing ??= startup?.then(app => app.close(), () => undefined) ?? Promise.resolve()
  }

  return { withRequest, close }
}
