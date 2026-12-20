import { createContainer, InjectionMode } from 'awilix'

/** One root per host. Request identity and transactions belong to execution/scope. */
export function createServiceContainer() {
  return createContainer({ strict: true, injectionMode: InjectionMode.PROXY })
}
