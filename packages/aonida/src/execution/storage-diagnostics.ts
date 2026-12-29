import type { StorageAdapter } from '../providers/storage/types.js'
import type { DiagnosticCheck, StorageProviderDiagnostic } from '../contracts/dashboard/diagnostics.js'
import { bounded, diagnosticCheck } from './health.js'

type Stores = Readonly<Record<string, StorageAdapter>>

/** Match the development defaults selected by createAppServicesFromConfig, without opening storage. */
export function storageInventory(stores: Stores = {}): StorageProviderDiagnostic[] {
  return [...new Set(['default', 'media', ...Object.keys(stores)])].sort().map(purpose => {
    const configured = stores[purpose]
    const adapter = configured ?? (purpose === 'media' ? stores.default : undefined)
    const provider = adapter ? (/^[a-z][a-z0-9._-]{0,63}$/.test(adapter.id) ? adapter.id : 'custom')
      : purpose === 'default' && stores.media ? 'local-default' : 'local'
    return { purpose, provider, source: configured ? 'explicit' : adapter ? 'inferred' : 'framework-default', probe: 'not-run' }
  })
}

async function probe(adapter: StorageAdapter): Promise<StorageProviderDiagnostic['probe']> {
  const controller = new AbortController()
  try {
    if (!adapter.probe) return 'not-run'
    await bounded(adapter.probe(controller.signal))
    return 'healthy'
  } catch {
    return 'failed'
  } finally { controller.abort() }
}

/** Doctor alone opts into provider reads. Aliases share one attempt per invocation. */
export async function inspectStorage(stores: Stores = {}): Promise<DiagnosticCheck[]> {
  const attempts = new Map<StorageAdapter, ReturnType<typeof probe>>()
  return Promise.all(storageInventory(stores).map(async item => {
    const adapter = stores[item.purpose] ?? (item.purpose === 'media' ? stores.default : undefined)
    if (adapter && !attempts.has(adapter)) attempts.set(adapter, probe(adapter))
    const result = adapter ? await attempts.get(adapter)! : 'not-run'
    return storageCheck(item, result)
  }))
}

export function declaredStorageChecks(inventory: readonly StorageProviderDiagnostic[]) {
  return inventory.map(item => storageCheck(item, 'not-run'))
}

function storageCheck(item: StorageProviderDiagnostic, result: StorageProviderDiagnostic['probe']): DiagnosticCheck {
  const status = result === 'healthy' ? 'healthy' : result === 'failed' ? 'unavailable' : 'unknown'
  const purpose = /^[a-zA-Z][a-zA-Z0-9._-]{0,63}$/.test(item.purpose) ? item.purpose : 'custom'
  const description = result === 'not-run' ? 'reachability unverified' : result === 'healthy' ? 'read probe succeeded' : 'read probe failed or timed out'
  return {
    ...diagnosticCheck('storage.' + purpose, status, `${item.provider} (${item.source}): ${description}.`,
      result === 'failed' ? 'Check provider credentials, endpoint and connectivity before retrying.' : undefined),
    evidence: result === 'not-run' ? 'not-probed' as const : 'probed' as const,
  }
}
