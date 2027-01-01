import { actorOperationContext, type AppServices, type HumanActor } from 'aonida/internal'

type Layer = { release: string; version: number }
type BrowserAuth = {
  roleActor(request: Request): Promise<{ status: string; actor?: HumanActor }>
  sessionId(actor: HumanActor): string | undefined
}
type Selection = { actor: string; expires: number; layers: readonly Layer[] }

const escape = (value: unknown) => (typeof value === 'string' ? value : '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;')

// Mount at /campaign on the Dashboard origin. Only this process holds preview selections.
export function releaseSite(services: AppServices, auth: BrowserAuth, origin: string, now = Date.now) {
  const selections = new Map<string, Selection>()
  const respond = (body: string, status = 200, location?: string) => new Response(body, {
    status, headers: {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store',
      'Referrer-Policy': 'same-origin', 'Content-Security-Policy': "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      ...(location && { Location: location }),
    },
  })
  const denied = () => respond('Preview unavailable. <a href="/campaign">Return to live</a>', 403)
  return async (request: Request) => {
    try {
      const url = new URL(request.url)
      if (url.origin !== origin || request.headers.has('x-api-key')) return denied()
      const post = request.method === 'POST'
      if (post && request.headers.get('origin') !== origin) return denied()
      if (!post && request.method !== 'GET') return denied()
      const preview = url.pathname === '/campaign/preview'
      if (!preview && url.pathname !== '/campaign' || post && !preview) return denied()
      const identity = preview ? await auth.roleActor(request) : undefined
      const actor = identity?.status === 'ok' ? identity.actor : undefined
      const session = actor && auth.sessionId(actor)
      const time = now()
      for (const [key, value] of selections) if (value.expires <= time) selections.delete(key)
      if (preview && (!actor || !session)) return denied()
      let selection = session ? selections.get(session) : undefined
      if (post && session && actor) {
        if (url.search === '?exit') {
          selections.delete(session)
          return respond('', 303, '/campaign')
        }
        // Only versioned identifiers travel on entry. No grant is carried by a link.
        const pins = url.searchParams.getAll('layer')
        if (!pins.length || pins.length > 4 || pins.some(pin => !/^[\da-f-]{36}@[1-9]\d{0,14}$/i.test(pin))) return denied()
        const layers = pins.map(pin => ({ release: pin.slice(0, 36), version: Number(pin.slice(37)) }))
        if (!selection && selections.size >= 100) return denied()
        selection = { actor: actor.id, expires: time + 300_000, layers }
      }
      if (preview && (!selection || selection.actor !== actor?.id)) return denied()
      const path = preview ? '/campaign/preview' : '/campaign'
      const id = url.searchParams.get('id')
      const locale = url.searchParams.get('locale') ?? undefined
      const language = locale ? '&amp;locale=' + encodeURIComponent(locale) : ''
      const categoryId = url.searchParams.get('category')
      const scope = selection && actor
        ? { perspective: { layers: selection.layers, depth: 2 }, context: actorOperationContext(actor, 'studio') }
        : { stage: 'published' as const }
      const body = await services.readDocuments(async (api, db) => {
        const query = { ...scope, model: 'product', ...(locale && { locale }) }
        const list = await api.find({ ...query, sort: 'title', pagination: { mode: 'page', limit: 20, total: true } })
        const current = categoryId ? await api.findById({ ...scope, model: 'category', id: categoryId }) : id ? await api.findById({ ...query, id }) : list.results[0]
        const nav = list.results.map(row => `<a href="${path}?id=${encodeURIComponent(row.id)}${language}">${escape(row.title)}</a>`).join(' ')
        const category = current?.category
        const relatedId = typeof category === 'string' ? category
          : category && typeof category === 'object' && 'id' in category && typeof category.id === 'string' ? category.id : undefined
        const related = relatedId && await api.findById({ ...scope, model: 'category', id: relatedId })
        const link = related ? `<a href="${path}?category=${encodeURIComponent(related.id)}${language}">${escape(related.title)}</a>` : ''
        const links: string[] = []
        for (const layer of selection?.layers ?? []) {
          const release = await db.previewManifest?.(layer.release)
          if (!release || release.version !== layer.version) throw new Error('Release unavailable.')
          const label = escape(layer.release) + ' v' + layer.version
          const model = categoryId ? 'category' : 'product'
          const checkpoints = release.campaignCount ? await db.previewCampaign?.(release.id) : undefined
          const member = current && (checkpoints?.find(entry => entry.model === model && entry.documentId === current.id &&
            (!entry.locale || entry.locale === current.locale)) ?? release.entries.find(entry => entry.model === model && entry.documentId === current.id &&
            (!entry.locales.length || typeof current.locale === 'string' && entry.locales.includes(current.locale))))
          if (!member) { links.push(label); continue }
          const target = new URLSearchParams({ releaseId: layer.release, version: String(layer.version), model, documentId: member.documentId,
            locale: typeof current.locale === 'string' ? current.locale : '' })
          links.push(`<a href="/dashboard/releases?${escape(target.toString())}">${label}</a>`)
        }
        const stack = links.join(' → ')
        return `<!doctype html><title>Campaign</title><header>${stack ? 'Hypothetical preview ' + stack + '<form method="post" action="/campaign/preview?exit"><button>Exit preview</button></form>' : 'Live'}</header>
          <nav>${nav}</nav><main><h1>${escape(current?.title)}</h1><p>${link}</p><p>Products: ${await api.count(query)}</p></main>`
      })
      if (session && selection && (now() >= selection.expires || !post && selections.get(session) !== selection)) return denied()
      if (post && session && selection) {
        selections.set(session, selection)
        return respond('', 303, locale ? path + '?locale=' + encodeURIComponent(locale) : path)
      }
      return respond(body)
    } catch { return denied() }
  }
}
