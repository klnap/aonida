import type { AppContext } from 'aonida/internal'

type ReviewMedia = Pick<AppContext['app']['media'], 'inspect' | 'usage' | 'get'>
type Reference = { model: string; id: string; path: string }
type Revision = { model: string; documentId: string; locale: string | null; id: string }

export async function reviewMediaVersion(media: ReviewMedia, reference: Reference, revision?: Revision): Promise<string | null> {
  const asset = { model: reference.model, id: reference.id }
  if (!revision) {
    const inspection = await media.inspect(asset)
    return inspection && !inspection.warnings.some(warning => warning.code === 'source-changed')
      ? inspection.sourceVersion : null
  }

  const limit = 50
  const maxPages = 200
  let total: number | undefined
  let version: string | undefined
  for (let page = 1; page <= maxPages; page++) {
    const usage = await media.usage({ ...asset, page, limit })
    total ??= usage.total
    if (!usage.ready || total !== usage.total || total > maxPages * limit ||
      usage.docs.length !== Math.min(limit, total - (page - 1) * limit)) return null
    for (const occurrence of usage.docs) {
      if (occurrence.scope !== 'revision' || occurrence.model !== revision.model ||
        occurrence.id !== revision.documentId || occurrence.recordId !== revision.id ||
        occurrence.locale !== revision.locale || occurrence.path !== reference.path) continue
      if (!('sourceVersion' in occurrence) || typeof occurrence.sourceVersion !== 'string' ||
        (version !== undefined && version !== occurrence.sourceVersion)) return null
      version = occurrence.sourceVersion
    }
    if (page * limit >= total) break
  }
  if (!version) return null
  // The ledger identifies the pin, but only storage can confirm the bytes still exist.
  const source = await media.get({ ...asset, sourceVersion: version })
  if (!source) return null
  await source.body.cancel()
  return version
}
