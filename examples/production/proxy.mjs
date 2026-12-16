// Disposable TLS edge, isolated Docker network only. No published ports.
import http from 'node:http'
import https from 'node:https'
import { readFileSync as read } from 'node:fs'

const server = https.createServer({ key: read('/keys/tls.key'), cert: read('/keys/tls.crt') }, (req, res) => {
  if (req.headers.host !== 'cms:8443') return res.writeHead(400).end()
  if (req.headers['transfer-encoding']) return res.writeHead(411).end()
  if (Number(req.headers['content-length']) > 1048576) return res.writeHead(413).end()
  for (const key of Object.keys(req.headers)) {
    if (/^(forwarded|x-forwarded|x-real-ip)/.test(key)) delete req.headers[key]
  }
  const upstream = http.request({
    hostname: '127.0.0.1', port: 4173, path: req.url, method: req.method,
    headers: { ...req.headers, 'x-forwarded-proto': 'https' },
  }, response => {
    res.writeHead(response.statusCode, response.headers)
    response.pipe(res)
  })
  upstream.on('error', () => res.writeHead(502).end())
  req.pipe(upstream)
}).listen(8443)
process.once('SIGTERM', () => server.close())
