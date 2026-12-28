import { describe, expect, test, vi } from 'vite-plus/test'
import { resendAdapter } from './resend.js'
import type { EmailMessage } from './index.js'

const apiKey = 're_test_secret_sentinel'
const base: EmailMessage = {
  from: { name: 'Aonida Mail', address: 'cms@example.test' },
  to: ['reader@example.test'],
  cc: [{ name: 'Editorial', address: 'editor@example.test' }],
  replyTo: { name: 'Support', address: 'support@example.test' },
  subject: 'Notification',
  html: '<p>Rendered body sentinel</p>',
  text: 'Rendered body sentinel',
  attachments: [{ filename: 'small.bin', content: new Uint8Array([0, 1, 255]), contentType: 'application/octet-stream' }],
}
const keyed: EmailMessage = { ...base, deliveryKey: 'notification:occurrence-7:recipient-a' }

describe('Resend email adapter', () => {
  test('sends the rendered message with a stable idempotency key and reports aggregate acceptance', async () => {
    let request: RequestInit | undefined
    let url = ''
    const adapter = resendAdapter({
      apiKey,
      fetch: async (input, init) => {
        url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        request = init
        return Response.json({ id: 'email_123' }, { status: 202 })
      },
    })
    const result = await adapter.send(keyed)
    expect(url).toBe('https://api.resend.com/emails')
    expect(new Headers(request?.headers).get('authorization')).toBe('Bearer ' + apiKey)
    expect(new Headers(request?.headers).get('idempotency-key')).toBe(keyed.deliveryKey)
    expect(typeof request?.body).toBe('string')
    expect(JSON.parse(request?.body as string)).toEqual({
      from: '"Aonida Mail" <cms@example.test>',
      to: ['reader@example.test'],
      cc: ['"Editorial" <editor@example.test>'],
      reply_to: ['"Support" <support@example.test>'],
      subject: 'Notification',
      html: '<p>Rendered body sentinel</p>',
      text: 'Rendered body sentinel',
      attachments: [{ filename: 'small.bin', content: 'AAH/', content_type: 'application/octet-stream' }],
    })
    expect(request?.redirect).toBe('error')
    expect(result).toEqual({ accepted: true, disposition: 'accepted', messageId: 'email_123' })
  })

  test('maps explicit permanent and temporary rejection without exposing response content', async () => {
    const permanent = resendAdapter({ apiKey, fetch: async () => Response.json({
      name: 'invalid_recipient', message: apiKey + ' private body marker',
    }, { status: 422 }) })
    const rejected = await permanent.send(base)
    expect(rejected).toMatchObject({
      accepted: false,
      disposition: 'terminal',
    })
    expect(JSON.stringify(rejected)).not.toContain(apiKey)
    expect(JSON.stringify(rejected)).not.toContain('private body marker')

    const throttled = resendAdapter({ apiKey, fetch: async () => Response.json({}, { status: 429 }) })
    expect(await throttled.send(base)).toMatchObject({ accepted: false, disposition: 'retryable' })
  })

  test('keeps 408 and 5xx outcomes unknown even with a delivery key', async () => {
    const serviceError = (deliveryKey?: string) => {
      return resendAdapter({
        apiKey,
        fetch: async () => Response.json({ name: 'internal_error' }, { status: 503 }),
      }).send(deliveryKey === undefined ? base : { ...base, deliveryKey })
    }
    expect(await serviceError()).toMatchObject({ disposition: 'unknown', accepted: false })
    expect(await serviceError(keyed.deliveryKey)).toMatchObject({ disposition: 'unknown', accepted: false })

    const timeoutResponse = resendAdapter({ apiKey, fetch: async () => Response.json({}, { status: 408 }) })
    expect(await timeoutResponse.send(keyed)).toMatchObject({ disposition: 'unknown' })

    const concurrent = resendAdapter({
      apiKey,
      fetch: async () => Response.json({ name: 'concurrent_idempotent_requests' }, { status: 409 }),
    })
    expect(await concurrent.send(keyed)).toMatchObject({ disposition: 'retryable' })
  })

  test('treats a network failure as unknown and keeps secrets and message content out of results', async () => {
    const adapter = resendAdapter({ apiKey, fetch: async () => { throw new Error(apiKey + ' Rendered body sentinel') } })
    const result = await adapter.send(base)
    expect(result).toEqual({ accepted: false, disposition: 'unknown' })
    expect(JSON.stringify(result)).not.toContain(apiKey)
    expect(JSON.stringify(result)).not.toContain('Rendered body sentinel')
  })

  test('rejects invalid configuration and delivery keys before making a request', async () => {
    const fetch = vi.fn(async () => Response.json({ id: 'email_123' }))
    expect(() => resendAdapter({ apiKey: '  ' })).toThrow()
    const adapter = resendAdapter({ apiKey, fetch })
    await expect(adapter.send({ ...base, deliveryKey: 'bad\r\nkey' })).rejects.toThrow()
    expect(fetch).not.toHaveBeenCalled()
  })
})
