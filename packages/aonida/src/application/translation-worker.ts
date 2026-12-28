import { parentPort, workerData } from 'node:worker_threads'
import type { FeatureDiscovery } from './feature-discovery.js'
import { catalogDiagnostic, writeTranslationCatalogs } from './translation-catalogs.js'

const { root, discovery } = workerData as { root: string; discovery: FeatureDiscovery }
try {
  const defaults = await writeTranslationCatalogs(root, discovery)
  parentPort!.postMessage({ defaults })
} catch (error) {
  parentPort!.postMessage({ diagnostic: catalogDiagnostic(error) })
}
