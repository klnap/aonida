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
    if (!this.#pending) {
      if (!this.#revision) this.invalidate()
      const revision = this.#revision
      const pending = this.#prepare(revision).finally(() => {
        this.#work.delete(pending)
        if (this.#pending === pending) this.#pending = undefined
      })
      this.#pending = pending
      this.#work.add(pending)
    }
    if (!signal) return this.#pending
    const cancelled = Promise.withResolvers<never>()
    const abort = () => cancelled.reject(signal.reason)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    try { return await Promise.race([this.#pending, cancelled.promise]) }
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
      this.#closing = Promise.allSettled([...this.#work, current?.resource.close()]).then(() => undefined)
    }
    return this.#closing
  }
}
