import { expect, test, vi } from 'vite-plus/test'
import { nativeNotificationTypes } from './builtins.js'
import { createElement } from 'react'
import { Notification, NotificationOverride, NotificationRegistry, createNotificationEmailJob } from './index.js'
import type { NotificationDefinition, NotificationEmailJobInput, NotificationEmailTemplate } from './types.js'

type Shipment = { readonly number: string }
const type = 'orders.shipped'
const ownerDefinition = {
  ...Notification<Shipment>({
    name: type,
    category: 'orders',
    channels: ['inApp', 'email'],
    messageKey: 'orders.shipped',
    validate: (value): value is Shipment => typeof value === 'object' && value !== null &&
      'number' in value && typeof value.number === 'string',
    email: {
      subject: ({ data }) => `Owner ${data.number}`,
      render: () => createElement('p', null, 'Owner copy'),
    },
  }),
  owner: 'orders',
}

const presentation = (label: string): NotificationEmailTemplate<Shipment> => ({
  subject: ({ data }) => `${label} ${data.number}`,
  render: () => createElement('p', null, `${label} copy`),
})

const registry = (override: ReturnType<typeof NotificationOverride>, source = 'brand') =>
  new NotificationRegistry([{ ...ownerDefinition }], [], [{ source, override }])

const subject = (template: ReturnType<NotificationRegistry['email']>, number = 'A17') => {
  if (!template || !('subject' in template)) throw new TypeError('Expected a subject/render template.')
  return template.subject({ data: { number }, resource: null })
}

test('resolves exact locale, normalized locale, general override, and owner default in order', () => {
  const general = NotificationOverride(ownerDefinition, { owner: 'orders', channel: 'email', email: presentation('general') })
  const polish = NotificationOverride(ownerDefinition, { owner: 'orders', channel: 'email', locale: 'pl', email: presentation('polski') })
  const regional = NotificationOverride(ownerDefinition, { owner: 'orders', channel: 'email', locale: 'pl-pl', email: presentation('regional') })
  const app = new NotificationRegistry([{ ...ownerDefinition }], [], [
    { source: 'app-general', override: general },
    { source: 'app-pl', override: polish },
    { source: 'app-region', override: regional },
  ])

  expect(subject(app.email(type, 'pl-PL'))).toBe('regional A17')
  expect(subject(app.email(type, 'pl-LT'))).toBe('polski A17')
  expect(subject(app.email(type, 'pl'))).toBe('polski A17')
  expect(subject(app.email(type, 'en-US'))).toBe('general A17')
  expect(subject(new NotificationRegistry([{ ...ownerDefinition }]).email(type, 'pl'), 'A17')).toBe('Owner A17')
})

test('keeps overrides local and does not change inbox definition or another app', () => {
  const override = NotificationOverride(ownerDefinition, { owner: 'orders', channel: 'email', locale: 'pl', email: presentation('app A') })
  const appA = registry(override, 'app-A')
  const appB = new NotificationRegistry([{ ...ownerDefinition }])

  expect(subject(appA.email(type, 'pl'))).toBe('app A A17')
  expect(subject(appB.email(type, 'pl'))).toBe('Owner A17')
  expect(appA.get(type)?.messageKey).toBe('orders.shipped')
  expect(appA.get(type)?.email).toBe(ownerDefinition.email)
})

test('reports the same conflicting source pair regardless of registration order', () => {
  const first = NotificationOverride(ownerDefinition, { owner: 'orders', channel: 'email', email: presentation('first') })
  const second = NotificationOverride(ownerDefinition, { owner: 'orders', channel: 'email', email: presentation('second') })
  const conflict = (entries: { source: string; override: typeof first }[]) => {
    try { new NotificationRegistry([{ ...ownerDefinition }], [], entries); return '' }
    catch (error) { return error instanceof Error ? error.message : String(error) }
  }
  const forward = conflict([{ source: 'source-alpha', override: first }, { source: 'source-beta', override: second }])
  const reverse = conflict([{ source: 'source-beta', override: second }, { source: 'source-alpha', override: first }])
  expect(forward).toContain('source-alpha')
  expect(forward).toContain('source-beta')
  expect(reverse).toBe(forward)
})

test('rejects unknown targets, wrong owners, channels, and invalid replacement data', () => {
  expect(() => registry(NotificationOverride(ownerDefinition, { owner: 'accounts', channel: 'email', email: presentation('wrong owner') }))).toThrow()
  expect(() => registry(NotificationOverride(ownerDefinition, { owner: 'orders', channel: 'sms', email: presentation('wrong channel') } as never))).toThrow()
  expect(() => registry(NotificationOverride({ ...ownerDefinition, name: 'orders.missing' }, { owner: 'orders', channel: 'email', email: presentation('unknown') }))).toThrow()
  const replacementValidator: NotificationDefinition<Shipment> & { readonly owner: string } = {
    ...ownerDefinition,
    validate: (value): value is Shipment => typeof value === 'object' && value !== null && 'number' in value,
  }
  const mismatchedValidator = NotificationOverride(replacementValidator, {
    owner: 'orders', channel: 'email', email: presentation('mismatched validator'),
  })
  expect(() => registry(mismatchedValidator)).toThrow()
  const guarded = registry(NotificationOverride(ownerDefinition, { owner: 'orders', channel: 'email', email: presentation('guarded') }))
  expect(() => subject(guarded.email(type), 42 as never)).toThrow('Invalid notification presentation data.')
})

test('queued owner identity cannot resolve to a namesake notification', async () => {
  const send = vi.fn(async () => ({ accepted: true }))
  const staleRegistry = new NotificationRegistry([{ ...ownerDefinition, owner: 'replacement-orders' }])
  const resolveRecipient = vi.fn(async () => ({
    email: 'recipient@example.test', emailEnabled: true, locale: 'pl',
  }))
  const job = createNotificationEmailJob(staleRegistry, resolveRecipient)
  const input: NotificationEmailJobInput & { readonly owner: string } = {
    owner: 'orders', recipientId: 'user-1', type, data: { number: 'A17' }, resource: null,
  }

  await expect(job.run({ input, app: { email: { send } } } as never)).rejects.toThrow('original notification owner is unavailable')
  expect(send).not.toHaveBeenCalled()
  expect(resolveRecipient).not.toHaveBeenCalled()
})

test('legacy jobs bind only to their reserved built-in definition', () => {
  const builtIn = nativeNotificationTypes[0]!
  const original = new NotificationRegistry([{ ...builtIn, owner: 'inboxNotifications' }])
  expect(original.queued(builtIn.name, undefined)?.name).toBe(builtIn.name)
  expect(original.queued(builtIn.name, 'other')).toBeUndefined()
  const replacement = new NotificationRegistry([{ ...builtIn, owner: 'other' }])
  expect(replacement.queued(builtIn.name, undefined)).toBeUndefined()
})
