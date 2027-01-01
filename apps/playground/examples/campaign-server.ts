import { createServer } from 'node:http'
import { releaseSite } from './release-site.js'

// Use the same application host and disposable database as the Playground fixture.
export async function serveCampaign(services: Parameters<typeof releaseSite>[0],
  authentication: Parameters<typeof releaseSite>[1], now = Date.now) {
  const server = createServer()
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw new Error('Campaign fixture needs a loopback port.')
  }
  const origin = 'http://127.0.0.1:' + address.port
  const site = releaseSite(services, authentication, origin, now)
  server.on('request', async (req, res) => {
    try {
      if (req.headers.host !== address.address + ':' + address.port) throw new Error('Unexpected origin.')
      const headers = new Headers()
      for (const [name, value] of Object.entries(req.headers)) {
        if (typeof value === 'string') headers.set(name, value)
      }
      const response = await site(new Request(origin + req.url, { method: req.method ?? 'GET', headers }))
      res.writeHead(response.status, Object.fromEntries(response.headers))
      res.end(await response.text())
    } catch {
      res.writeHead(400, { 'Cache-Control': 'private, no-store' })
      res.end()
    }
  })
  return { server, origin }
}
