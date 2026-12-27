import { isDocumentId } from 'aonida/internal'
import type { ContentAPIOptions, AppServices } from 'aonida/internal'
import { Hono } from 'hono'
import { parseByteRange } from './media-range.js'

const path = '/api/content/v1/media/assets'

export function localPublicMediaPolicy(port: number, configuredIds?: string, apiPath = '/api'): ContentAPIOptions['publicMediaUrl'] {
  if (!configuredIds?.trim()) return undefined
  const ids = new Set(configuredIds.split(',').map(value => value.trim()))
  if ([...ids].some(id => !isDocumentId(id))) throw new Error('DASHBOARD_PUBLIC_MEDIA_IDS must contain comma-separated asset document IDs.')
  return ({ model, id }) => model === 'assets' && ids.has(id) ? `http://127.0.0.1:${port}${apiPath.replace(/\/$/, '')}${path.slice('/api'.length)}/${id}` : undefined
}

export function createLocalPublicMediaAPI(runtime: AppServices): Hono {
  const app = new Hono()
  app.on(['GET', 'HEAD'], path + '/:id', async context => {
    const id = context.req.param('id')
    const headers = new Headers({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Access-Control-Allow-Origin': '*',
    })
    if (!id || !isDocumentId(id)) return new Response(null, { status: 404, headers })
    const resource = { model: 'assets', id }
    try {
      const asset = await runtime.content.resolvePublicMedia(resource, context.req.raw.signal)
      if (!asset || asset.size === null || !Number.isSafeInteger(asset.size) || asset.size < 0 || !asset.mimeType) {
        return new Response(null, { status: 404, headers })
      }
      const range = parseByteRange(context.req.header('range'), asset.size)
      headers.set('Accept-Ranges', 'bytes')
      if (range === false) {
        headers.set('Content-Range', `bytes */${asset.size}`)
        return new Response(null, { status: 416, headers })
      }
      const inline = /^(?:image\/(?:jpeg|png|gif|webp)|audio\/[a-z0-9.+-]+|video\/[a-z0-9.+-]+)$/i.test(asset.mimeType)
      headers.set('Content-Type', inline ? asset.mimeType : 'application/octet-stream')
      headers.set('Content-Disposition', inline ? 'inline' : 'attachment')
      if (context.req.method === 'HEAD') {
        // HEAD confirms the local file still exists. Projection itself uses the media journal.
        const file = await runtime.media.stat(resource)
        if (!file || file.size !== asset.size || file.contentType !== asset.mimeType) return new Response(null, { status: 404, headers })
        headers.set('Content-Length', String(range ? range.end - range.start + 1 : asset.size))
        if (range) headers.set('Content-Range', `bytes ${range.start}-${range.end}/${asset.size}`)
        return new Response(null, { status: range ? 206 : 200, headers })
      }
      const file = await runtime.media.get({ ...resource, ...(range || {}) })
      if (!file) return new Response(null, { status: 404, headers })
      if (file.size !== asset.size || file.contentType !== asset.mimeType) {
        await file.body.cancel()
        return new Response(null, { status: 404, headers })
      }
      headers.set('Content-Length', String(range ? file.end - file.start + 1 : file.size))
      if (range) headers.set('Content-Range', `bytes ${file.start}-${file.end}/${file.size}`)
      return new Response(file.body, { status: range ? 206 : 200, headers })
    } catch {
      return new Response(null, { status: 503, headers })
    }
  })
  return app
}
