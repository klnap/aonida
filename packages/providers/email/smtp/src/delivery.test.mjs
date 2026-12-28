import { expect, test, vi } from 'vite-plus/test'
import nodemailer from 'nodemailer'
import { smtpAdapter } from './index.js'

test('SMTP preserves recipient outcomes and attachment bytes without retrying an uncertain send', async () => {
  const close = vi.fn()
  const sendMail = vi
    .fn()
    .mockResolvedValueOnce({
      accepted: ['one@example.test'],
      rejected: ['two@example.test'],
      rejectedErrors: [{ recipient: 'two@example.test', responseCode: 450 }],
      messageId: 'message-1',
    })
    .mockResolvedValueOnce({ accepted: [], rejected: ['two@example.test'] })
    .mockRejectedValueOnce(new Error('connection lost'))
  const create = vi.spyOn(nodemailer, 'createTransport').mockReturnValue({ sendMail, close })
  try {
    const adapter = smtpAdapter({ host: 'smtp.example.test' })
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ port: 587, secure: false, requireTLS: true }),
    )
    const message = {
      from: { name: 'Author', address: 'author@example.test' },
      to: ['one@example.test', { name: 'Two', address: 'two@example.test' }],
      cc: 'copy@example.test',
      bcc: ['private@example.test'],
      replyTo: 'reply@example.test',
      subject: 'Report',
      html: '<p>Attached</p>',
      text: 'Attached',
      attachments: [
        {
          filename: 'report.bin',
          contentType: 'application/octet-stream',
          content: new Uint8Array([0, 255]),
        },
      ],
    }
    expect(await adapter.send(message)).toEqual({
      accepted: true,
      acceptedRecipients: ['one@example.test'],
      rejectedRecipients: ['two@example.test'],
      disposition: 'accepted',
      outcomes: [
        { address: 'one@example.test', disposition: 'accepted' },
        { address: 'two@example.test', disposition: 'retryable' },
        { address: 'copy@example.test', disposition: 'unknown' },
        { address: 'private@example.test', disposition: 'unknown' },
      ],
      messageId: 'message-1',
    })
    message.attachments[0].content.fill(1)
    expect(sendMail.mock.calls[0][0]).toEqual({
      ...message,
      attachments: [{ ...message.attachments[0], content: Buffer.from([0, 255]) }],
    })
    const plain = { to: 'two@example.test', subject: 'Report', text: 'Ready' }
    expect(await adapter.send(plain)).toEqual({
      accepted: false,
      acceptedRecipients: [],
      rejectedRecipients: ['two@example.test'],
      disposition: 'unknown',
      outcomes: [{ address: 'two@example.test', disposition: 'unknown' }],
    })
    expect(sendMail.mock.calls[1][0]).toEqual(plain)
    expect(await adapter.send(plain)).toMatchObject({ accepted: false, disposition: 'unknown',
      outcomes: [{ address: 'two@example.test', disposition: 'unknown' }] })
    expect(sendMail).toHaveBeenCalledTimes(3)
    await adapter.close()
    expect(close).toHaveBeenCalledOnce()
  } finally {
    create.mockRestore()
  }
})

test('SMTP retries only an explicitly transient pre-submit rejection and sanitizes provider details', async () => {
  const sendMail = vi.fn()
    .mockRejectedValueOnce(Object.assign(new Error('smtp password and raw server reply'), {
      command: 'RCPT TO', responseCode: 451, rejected: ['two@example.test'],
      rejectedErrors: [{ recipient: 'two@example.test', responseCode: 451 }],
    }))
    .mockRejectedValueOnce(Object.assign(new Error('bad command sequence'), {
      command: 'RCPT TO', responseCode: 503, rejected: ['two@example.test'],
      rejectedErrors: [{ recipient: 'two@example.test', responseCode: 503 }],
    }))
    .mockRejectedValueOnce(Object.assign(new Error('connection lost'), { command: 'DATA', code: 'ESOCKET' }))
  const create = vi.spyOn(nodemailer, 'createTransport').mockReturnValue({ sendMail, close: vi.fn() })
  try {
    const adapter = smtpAdapter({ host: 'smtp.example.test' })
    const message = { to: 'two@example.test', subject: 'Report', text: 'Ready' }
    const retryable = await adapter.send(message)
    expect(retryable).toMatchObject({ accepted: false, disposition: 'retryable',
      rejectedRecipients: ['two@example.test'], outcomes: [{ address: 'two@example.test', disposition: 'retryable' }] })
    expect(JSON.stringify(retryable)).not.toContain('smtp password')
    expect(JSON.stringify(retryable)).not.toContain('raw server reply')
    expect(await adapter.send(message)).toMatchObject({ accepted: false, disposition: 'terminal',
      outcomes: [{ address: 'two@example.test', disposition: 'terminal' }] })
    expect(await adapter.send(message)).toMatchObject({ accepted: false, disposition: 'unknown',
      outcomes: [{ address: 'two@example.test', disposition: 'unknown' }] })
  } finally { create.mockRestore() }
})
