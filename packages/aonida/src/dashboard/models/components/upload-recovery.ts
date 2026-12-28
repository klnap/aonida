import type { UploadTransfer } from '@aonida/modules/browser'

export async function uploadSourceFingerprint(file: File): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()))
  const hash = [...digest].map(byte => byte.toString(16).padStart(2, '0')).join('')
  return JSON.stringify([file.name, file.type, file.size, hash])
}

export function uploadRecoveryKey(model: string, destination: string | undefined, fingerprint: string): string {
  return `aonida:upload-recovery:v1:${encodeURIComponent(model)}:${encodeURIComponent(destination ?? '')}:${fingerprint}`
}

export function loadUploadTransfer(key: string): UploadTransfer | undefined {
  try {
    const stored = sessionStorage.getItem(key)
    if (!stored) return undefined
    const value: unknown = JSON.parse(stored)
    if (!value || typeof value !== 'object' || Array.isArray(value) || !('transfer' in value)) return undefined
    return value.transfer as UploadTransfer
  } catch { return undefined }
}

export function saveUploadTransfer(key: string, transfer: UploadTransfer): void {
  try { sessionStorage.setItem(key, JSON.stringify({ transfer })) }
  catch { /* The in-memory transfer still supports retrying until this form closes. */ }
}

export function clearUploadTransfer(key: string): void {
  try { sessionStorage.removeItem(key) }
  catch { /* Cleanup is best effort. */ }
}
