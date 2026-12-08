import { describe, expect, test } from 'bun:test'
import { smtpAdapter } from './index.js'

describe('SMTP adapter', () => {
  test('validates provider connection configuration and advertises SMTP acceptance semantics', () => {
    expect(() => smtpAdapter({ host: '' })).toThrow('SMTP host is required')
    expect(() => smtpAdapter({ host: 'mail.example.test', port: 65_536 })).toThrow('SMTP port')
    const adapter = smtpAdapter({ host: 'mail.example.test', from: 'cms@example.test' })
    expect(adapter).toMatchObject({ name: 'smtp', delivers: true, defaultFrom: 'cms@example.test' })
  })
})
