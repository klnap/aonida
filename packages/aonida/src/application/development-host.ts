export interface DevelopmentResource {
  close(): Promise<void>
}

type Generation<T> = { revision: number; resource: T }

/** One supervisor owns one host. A caller's abort never cancels shared initialization. */
export class DevelopmentHost<T extends DevelopmentResource> {
  #revision = 0
  #active: Generation<T> | undefined
  #pending: Promise<Generation<T> | undefined> | undefined
  #work = new Set<Promise<unknown>>()
  #closing: Promise<void> | undefined

  get revision() { return this.#revision }
  get active() { return this.#active }

  constructor(private readonly start: (revision: number) => Promise<T>) {}

  invalidate() {
    if (this.#closing) throw new Error('Development host is closed.')
    this.#revision++
    this.#pending = undefined
  }

  async acquire(signal?: AbortSignal): Promise<Generation<T> | undefined> {
    signal?.throwIfAborted()
    if (this.#closing) throw new Error('Development host is closed.')
    if (this.#active?.revision === this.#revision) return this.#active
    let pending = this.#pending
    if (!pending) {
      if (!this.#revision) this.invalidate()
      const revision = this.#revision
      // Startup can synchronously re-enter acquire, invalidate or close.
      const candidate = Promise.withResolvers<Generation<T> | undefined>()
      pending = candidate.promise.finally(() => {
        this.#work.delete(candidate.promise)
        if (this.#pending === pending) this.#pending = undefined
      })
      this.#pending = pending
      this.#work.add(candidate.promise)
      candidate.resolve(this.#prepare(revision))
    }
    if (!signal) return pending
    const cancelled = Promise.withResolvers<never>()
    const abort = () => cancelled.reject(signal.reason)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    try { return await Promise.race([pending, cancelled.promise]) }
    finally { signal.removeEventListener('abort', abort) }
  }

  async #prepare(revision: number) {
    const resource = await this.start(revision)
    if (this.#closing || revision !== this.#revision) {
      await resource.close()
      return undefined
    }
    const previous = this.#active
    const generation = { revision, resource }
    this.#active = generation
    if (previous) await previous.resource.close()
    return this.#active === generation && revision === this.#revision ? generation : undefined
  }

  close() {
    if (!this.#closing) {
      const current = this.#active
      this.#active = undefined
      this.#closing = Promise.allSettled([...this.#work, Promise.resolve().then(() => current?.resource.close())]).then(() => undefined)
    }
    return this.#closing
  }
}
