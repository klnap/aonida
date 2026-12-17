import { expect, test } from 'vite-plus/test'
import { createSanityPublicMediaUrl, sanityStorage } from './index.js'
const options = { projectId: 'demo', dataset: 'public' }
const key = 'file-abc-pdf'
const asset = {
  _id: key,
  _type: 'sanity.fileAsset',
  size: 4,
  url: 'https://cdn.sanity.io/files/demo/public/abc.pdf',
}
function reader(document, fetch) {
  return sanityStorage({ ...options, client: { getDocument: async () => document }, fetch })
}

test('public URLs require the configured storage and apply bounded transforms to images only', () => {
  const config = { ...options, storageId: 'archive', imageWidth: 4096, imageQuality: 100 }
  const resolve = createSanityPublicMediaUrl(config)
  const url = (objectKey, storage = 'archive') =>
    resolve({ model: 'assets', id: 'logical' }, { storage, objectKey })
  expect(url(key)).toBe(asset.url)
  expect(url('image-xyz-800x600-jpg')).toBe(
    'https://cdn.sanity.io/images/demo/public/xyz-800x600.jpg?w=4096&q=100',
  )
  expect(url(key, 'other')).toBeUndefined()
  expect(url('file-invalid-name-pdf')).toBeUndefined()
  for (const patch of [
    { imageWidth: 4097 },
    { imageQuality: 0 },
    { imageQuality: 1.5 },
    { projectId: 'demo/other' },
    { dataset: '../private' },
  ])
    expect(() => createSanityPublicMediaUrl({ ...config, ...patch })).toThrow()
})

test('invalid asset metadata cannot start delivery, and optional metadata has safe defaults', async () => {
  const fetch = () => {
    throw Error('unexpected network request')
  }
  for (const patch of [
    { _id: 'file-other-pdf' },
    { _type: 'post' },
    { size: 0 },
    { size: 1.5 },
    { mimeType: [] },
    { url: asset.url + '?q=1' },
    { url: asset.url.replace('public', 'private') },
    { url: asset.url.replace('https:', 'http:') },
    { url: 'not a URL' },
  ])
    expect(await reader({ ...asset, ...patch }, fetch).get({ key })).toBeNull()
  const storage = reader(
    { ...asset, mimeType: 'bad', originalFilename: '../dir/..', _createdAt: 'bad' },
    fetch,
  )
  expect(await storage.stat(key)).toMatchObject({
    contentType: 'application/pdf',
    filename: 'asset.bin',
    createdAt: '1970-01-01T00:00:00.000Z',
  })
  for (const range of [{ start: -1 }, { start: 4 }, { start: 2, end: 1 }, { end: 4 }])
    expect(await storage.get({ key, ...range })).toBeNull()
})

test('delivery cancels invalid responses and detects byte-count mismatches during streaming', async () => {
  for (const status of [200, 206, 503]) {
    let cancelled = false
    const response = new Response(
      new ReadableStream({
        cancel() {
          cancelled = true
        },
      }),
      { status, headers: { 'content-length': '5' } },
    )
    expect(await reader(asset, () => response).get({ key })).toBeNull()
    expect(cancelled).toBe(true)
  }
  for (const value of ['abc', 'abcde', 'abcd']) {
    const object = await reader(asset, (_url, init) => {
      expect(init.redirect).toBe('error')
      return new Response(new TextEncoder().encode(value))
    }).get({ key })
    const content = new Response(object.body).text()
    if (value === 'abcd') expect(await content).toBe(value)
    else await expect(content).rejects.toThrow(value === 'abc' ? /truncated/ : /more bytes/)
  }
})
