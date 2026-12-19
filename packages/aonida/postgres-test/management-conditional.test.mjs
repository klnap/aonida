import { expect, test } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'

test('Management checks the draft revision under lock and authenticates before If-Match', async () => {
  await scenario(async ({ request, anonymous, services: { api } }) => {
    const draft = await api.create({
      model: 'categories',
      locale: 'en',
      data: { identifier: 'hero', slug: 'hero', name: 'Initial' },
    })
    const path = 'models/categories/documents/' + draft.id
    const read = () => request(path + '?locale=en&stage=draft', 'GET', undefined, 'raw')
    const initial = await read()
    expect(initial.status).toBe(200)
    expect(initial.headers.get('cache-control')).toContain('no-store')
    const tag = initial.headers.get('etag')
    expect(tag).toMatch(/^"document-/)
    const update = (client, name, condition = tag) =>
      client(path, 'PATCH', { locale: 'en', data: { name } }, 'raw', { 'If-Match': condition })

    expect((await update(anonymous, 'Denied')).status).toBe(401)
    expect((await update(request, 'Weak', 'W/' + tag)).status).toBe(412)
    const results = await Promise.all([update(request, 'First'), update(request, 'Second')])
    expect(results.filter((result) => result.status === 200)).toHaveLength(1)
    const conflict = results.find((result) => result.status !== 200)
    // The relationship lock can reject an overlapping writer before the revision check.
    if (conflict.status === 409) expect((await conflict.json()).error.code).toBe('REFERENCE_BUSY')
    else expect(conflict.status).toBe(412)
    expect((await update(request, 'Stale')).status).toBe(412)
    const current = await read()
    expect(current.headers.get('etag')).not.toBe(tag)
    expect((await current.json()).document.version).toBe(draft.version + 1)
  })
}, 30000)
