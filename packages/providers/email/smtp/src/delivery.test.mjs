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
    })
    expect(sendMail.mock.calls[1][0]).toEqual(plain)
    await expect(adapter.send(plain)).rejects.toThrow('connection lost')
    expect(sendMail).toHaveBeenCalledTimes(3)
    await adapter.close()
    expect(close).toHaveBeenCalledOnce()
  } finally {
    create.mockRestore()
  }
})
