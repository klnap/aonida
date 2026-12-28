import { afterEach, expect, test, vi } from 'vite-plus/test'
import { clearUploadTransfer, loadUploadTransfer, saveUploadTransfer, uploadRecoveryKey, uploadSourceFingerprint } from './upload-recovery.js'

afterEach(() => vi.unstubAllGlobals())

test('a same-size replacement has a different recovery identity', async () => {
  const values = new Map()
  vi.stubGlobal('sessionStorage', {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  })
  const first = new File(['abc'], 'asset.png', { type: 'image/png' })
  const replacement = new File(['xyz'], 'asset.png', { type: 'image/png' })
  const firstKey = uploadRecoveryKey('asset', 'images', await uploadSourceFingerprint(first))
  const replacementKey = uploadRecoveryKey('asset', 'images', await uploadSourceFingerprint(replacement))
  const transfer = { model: 'asset', id: 'doc_01ar8z5nr9rdqag8m75zcdr001', ticket: 'ticket', filename: first.name,
    contentType: first.type, size: first.size, expiresAt: '2099-01-01', endpoint: 'https://upload.example.test/parts', protocolVersion: 2,
    multipart: { partSize: 8 * 1024 * 1024, partCount: 1 } }
  saveUploadTransfer(firstKey, transfer)
  expect(loadUploadTransfer(firstKey)).toEqual(transfer)
  expect(loadUploadTransfer(replacementKey)).toBeUndefined()
  clearUploadTransfer(firstKey)
  expect(loadUploadTransfer(firstKey)).toBeUndefined()
})

test('changing the storage destination cannot restore another destination transfer', async () => {
  const values = new Map()
  vi.stubGlobal('sessionStorage', {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  })
  const source = new File(['abc'], 'asset.png', { type: 'image/png' })
  const fingerprint = await uploadSourceFingerprint(source)
  const firstKey = uploadRecoveryKey('asset', 'images', fingerprint)
  const changedKey = uploadRecoveryKey('asset', 'archive', fingerprint)
  const transfer = { model: 'asset', id: 'doc_01ar8z5nr9rdqag8m75zcdr001', ticket: 'ticket', filename: source.name,
    contentType: source.type, size: source.size, expiresAt: '2099-01-01', endpoint: 'https://upload.example.test/parts', protocolVersion: 2,
    multipart: { partSize: 8 * 1024 * 1024, partCount: 1 }, sourceFingerprint: fingerprint }
  saveUploadTransfer(firstKey, transfer)
  expect(loadUploadTransfer(changedKey)).toBeUndefined()
})
