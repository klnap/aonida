import { describe, expect, test } from 'vite-plus/test'
import { createServer, type Socket } from 'node:net'
import { once } from 'node:events'
import { smtpAdapter } from './index.js'

async function smtpFixture(options: {
  readonly recipientReply?: (address: string) => string | undefined
  readonly dropAfterData?: boolean
  readonly greetingDelayMs?: number
} = {}) {
  const server = createServer((socket: Socket) => {
    socket.setEncoding('utf8')
    const greet = () => { if (!socket.destroyed) socket.write('220 fixture ESMTP ready\r\n') }
    if (options.greetingDelayMs) setTimeout(greet, options.greetingDelayMs)
    else greet()
    let buffer = ''
    let dataMode = false
    socket.on('data', chunk => {
      buffer += chunk
      for (;;) {
        const end = buffer.indexOf('\r\n')
        if (end < 0) break
        const line = buffer.slice(0, end)
        buffer = buffer.slice(end + 2)
        if (dataMode) {
          if (line === '.') {
            dataMode = false
            if (options.dropAfterData) socket.destroy()
            else socket.write('250 2.0.0 queued\r\n')
          }
          continue
        }
        if (/^EHLO /i.test(line)) socket.write('250-fixture\r\n250 SIZE 10000000\r\n')
        else if (/^MAIL FROM:/i.test(line)) socket.write('250 sender ok\r\n')
        else if (/^RCPT TO:/i.test(line)) {
          const recipient = /^RCPT TO:\s*<([^>]+)>/i.exec(line)?.[1] ?? ''
          socket.write(options.recipientReply?.(recipient) ?? '250 recipient ok\r\n')
        } else if (/^DATA$/i.test(line)) { dataMode = true; socket.write('354 send message\r\n') }
        else if (/^QUIT$/i.test(line)) { socket.end('221 bye\r\n') }
        else socket.write('250 ok\r\n')
      }
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = (server.address() as { port: number }).port
  return { port, close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())) }
}

describe('SMTP adapter', () => {
  test('validates provider connection configuration and advertises SMTP acceptance semantics', () => {
    expect(() => smtpAdapter({ host: '' })).toThrow('SMTP host is required')
    expect(() => smtpAdapter({ host: 'mail.example.test', port: 65_536 })).toThrow('SMTP port')
    const adapter = smtpAdapter({ host: 'mail.example.test', from: 'cms@example.test' })
    expect(adapter).toMatchObject({ name: 'smtp', delivers: true, defaultFrom: 'cms@example.test' })
  })

  test('exposes transport cleanup to application shutdown', async () => {
    const adapter = smtpAdapter({ host: 'mail.example.test', from: 'cms@example.test' })
    expect(typeof adapter.close).toBe('function')
    await adapter.close?.()
  })

  test('classifies per-recipient transient and permanent SMTP replies against a local fixture', async () => {
    const fixture = await smtpFixture({ recipientReply: address => address.startsWith('retry@')
      ? '451 4.7.1 temporary fixture secret\r\n' : address.startsWith('reject@') ? '550 5.1.1 rejected\r\n' : undefined })
    const adapter = smtpAdapter({ host: '127.0.0.1', port: fixture.port, secure: false, requireTLS: false })
    try {
      const result = await adapter.send({ to: ['retry@example.test', 'reject@example.test', 'ok@example.test'],
        subject: 'fixture', text: 'message' })
      expect(result).toMatchObject({ accepted: true, disposition: 'accepted',
        acceptedRecipients: ['ok@example.test'],
        rejectedRecipients: ['retry@example.test', 'reject@example.test'],
        outcomes: [
          { address: 'retry@example.test', disposition: 'retryable' },
          { address: 'reject@example.test', disposition: 'terminal' },
          { address: 'ok@example.test', disposition: 'accepted' },
        ],
      })
      expect(JSON.stringify(result)).not.toContain('fixture secret')
    } finally { await adapter.close?.(); await fixture.close() }
  }, 10_000)

  test('reports an all-recipient 4xx rejection as retryable through a local fixture', async () => {
    const fixture = await smtpFixture({ recipientReply: () => '451 4.7.1 try later\r\n' })
    const adapter = smtpAdapter({ host: '127.0.0.1', port: fixture.port, secure: false, requireTLS: false })
    try {
      expect(await adapter.send({ to: 'retry@example.test', subject: 'fixture', text: 'message' })).toMatchObject({
        accepted: false, disposition: 'retryable', rejectedRecipients: ['retry@example.test'],
        outcomes: [{ address: 'retry@example.test', disposition: 'retryable' }],
      })
    } finally { await adapter.close?.(); await fixture.close() }
  }, 10_000)

  test('reports an all-recipient 5xx rejection as terminal through a local fixture', async () => {
    const fixture = await smtpFixture({ recipientReply: () => '550 5.1.1 rejected\r\n' })
    const adapter = smtpAdapter({ host: '127.0.0.1', port: fixture.port, secure: false, requireTLS: false })
    try {
      expect(await adapter.send({ to: 'reject@example.test', subject: 'fixture', text: 'message' })).toMatchObject({
        accepted: false, disposition: 'terminal', rejectedRecipients: ['reject@example.test'],
        outcomes: [{ address: 'reject@example.test', disposition: 'terminal' }],
      })
    } finally { await adapter.close?.(); await fixture.close() }
  }, 10_000)

  test('marks a known greeting timeout before the SMTP handshake retryable', async () => {
    const fixture = await smtpFixture({ greetingDelayMs: 300 })
    const adapter = smtpAdapter({ host: '127.0.0.1', port: fixture.port, secure: false, requireTLS: false, greetingTimeout: 75 })
    try {
      expect(await adapter.send({ to: 'reader@example.test', subject: 'fixture', text: 'message' })).toMatchObject({
        accepted: false, disposition: 'retryable', outcomes: [{ address: 'reader@example.test', disposition: 'retryable' }],
      })
    } finally { await adapter.close?.(); await fixture.close() }
  }, 10_000)

  test('keeps a connection lost after DATA unknown through a local fixture', async () => {
    const fixture = await smtpFixture({ dropAfterData: true })
    const adapter = smtpAdapter({ host: '127.0.0.1', port: fixture.port, secure: false, requireTLS: false, socketTimeout: 500 })
    try {
      expect(await adapter.send({ to: 'reader@example.test', subject: 'fixture', text: 'message' })).toMatchObject({
        accepted: false, disposition: 'unknown', outcomes: [{ address: 'reader@example.test', disposition: 'unknown' }],
      })
    } finally { await adapter.close?.(); await fixture.close() }
  }, 10_000)
})
