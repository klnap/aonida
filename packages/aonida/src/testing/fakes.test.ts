import { describe, expect, test } from 'vite-plus/test'
import { fakeEmail, fakeEvents, fakeNotifications, fakeQueue, fakeStorage, fakeTranslation } from './fakes.js'

describe('isolated testing fakes', () => {
  test('email and notification calls are captured per fake instance', async () => {
    const first = fakeEmail()
    const second = fakeEmail()
    await first.adapter.send({ from: 'sender@example.test', to: 'reader@example.test', subject: 'Hello', text: 'Body' })
    expect(first.calls.all).toHaveLength(1)
    expect(second.calls.all).toEqual([])

    const notify = fakeNotifications()
    notify.setTypes([{ name: 'test', category: 'test', channels: ['inApp'], optional: true, messageKey: 'test.notify' }], ['test'])
    const result = await notify.api.send({ type: 'test', recipients: ['user:a', 'user:b'], data: {}, idempotencyKey: 'notify-test-1' })
    expect(result).toEqual({ created: 2, duplicates: 0, skipped: 0 })
    expect(notify.calls.all).toHaveLength(1)
  })

  test('email calls are sanitized and the next delivery failure is deterministic', async () => {
    const email = fakeEmail()
    const failure = new Error('injected provider failure')
    email.failNext(failure)
    const message = {
      from: 'sender@example.test', to: ['reader@example.test', 'owner@example.test'],
      subject: 'private subject', text: 'private message',
    }
    await expect(email.adapter.send(message)).rejects.toBe(failure)
    expect(email.calls.all).toEqual([{ method: 'send', recipients: 2, hasHtml: false, hasText: true }])
    expect(JSON.stringify(email.calls.all)).not.toContain('private')
    await expect(email.adapter.send(message)).resolves.toBe(email.accepted)
    expect(email.calls.all).toHaveLength(2)
  })

  test('fake queue captures dispatch without executing handlers', async () => {
    const queue = fakeQueue()
    let ran = false
    const execution = await queue.api.enqueue('test.job', { value: 3 })
    expect(execution.status).toBe('queued')
    expect(queue.calls.all[0]).toMatchObject({ method: 'enqueue', name: 'test.job', input: { value: 3 } })
    await expect(queue.api.processBatch()).rejects.toThrow('does not execute queue workers')
    expect(ran).toBe(false)
  })

  test('storage is instance local and supports real adapter contract round trips', async () => {
    const first = fakeStorage()
    const second = fakeStorage()
    const metadata = await first.adapter.put({
      key: 'test-object', body: new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([1, 2, 3])); controller.close() } }),
      contentType: 'application/octet-stream', filename: 'fixture.bin', maxBytes: 3,
    })
    expect(await second.adapter.stat(metadata.key)).toBeNull()
    expect(first.calls.all[0]).toEqual({ method: 'put', key: 'test-object', contentType: 'application/octet-stream', filename: 'fixture.bin', maxBytes: 3 })
    const object = await first.adapter.get({ key: metadata.key, start: 1, end: 1 })
    expect([...new Uint8Array(await new Response(object!.body).arrayBuffer())]).toEqual([2])
    expect(first.calls.all).toEqual([
      { method: 'put', key: 'test-object', contentType: 'application/octet-stream', filename: 'fixture.bin', maxBytes: 3 },
      { method: 'get', key: 'test-object', start: 1, end: 1 },
    ])
  })

  test('translation requires an explicit test response and events are independently captured', async () => {
    const translation = fakeTranslation()
    const request = { sourceLocale: 'en', targetLocale: 'fr', units: [{ id: 'title', text: 'Hello' }], signal: new AbortController().signal }
    await expect(translation.provider.translate(request)).rejects.toThrow('respondWith')
    translation.respondWith(({ units }) => ({ units: units.map(unit => ({ id: unit.id, text: 'Bonjour' })) }))
    expect(await translation.provider.translate(request)).toEqual({ units: [{ id: 'title', text: 'Bonjour' }] })
    expect(translation.calls.all).toHaveLength(2)

    const events = fakeEvents()
    const otherEvents = fakeEvents()
    events.capture('content.published', { id: 'doc-1' })
    expect(events.calls.all).toHaveLength(1)
    expect(otherEvents.calls.all).toEqual([])
  })
})
