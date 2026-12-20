import { expect, test, vi } from 'vite-plus/test'
import { runManagementCLI } from './index.js'

test.each([
  [['media', 'list', '--models', 'asset'], 'Option --models is not valid'],
  [['no-such-command'], 'Unknown or incomplete command'],
  [['schema', '--json=true'], 'does not accept a value'],
  [['schema', '--url'], 'requires a value'],
  [['schema', '--url=one', '--url=two'], 'Invalid or repeated option'],
] as const)('reports invalid command arguments without accessing the target (%j)', async (args, reason) => {
  const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  const fetcher = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Network calls forbidden in this test'))
  try {
    expect(await runManagementCLI([...args, '--json'])).toBe(2)
    expect(output).toHaveBeenCalledTimes(1)
    expect(JSON.parse(String(output.mock.calls[0]?.[0]))).toEqual({
      error: { code: 'INVALID_ARGUMENTS', message: expect.stringContaining(reason), outcome: 'not_started' },
    })
    expect(fetcher).not.toHaveBeenCalled()
  } finally {
    output.mockRestore()
    fetcher.mockRestore()
  }
})

test('a lost publication response is never retried or described as a failed write', async () => {
  const credential = crypto.randomUUID()
  const origin = 'http://127.0.0.1:4173'
  const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  vi.stubEnv('AONIDA_API_KEY', credential)
  const fetcher = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('private upstream detail'))
  try {
    const command = ['documents', 'publish', 'article', 'doc', '--url', origin, '--locale', 'pl', '--json']
    expect(await runManagementCLI([...command, '--version', '0'])).toBe(2)
    expect(fetcher).not.toHaveBeenCalled()
    expect(await runManagementCLI([...command, '--version', '7'])).toBe(3)
    expect(fetcher).toHaveBeenCalledTimes(1)
    const [url, init] = fetcher.mock.calls[0]!
    expect(String(url)).toBe(origin + '/api/admin/management/v1/models/article/documents/doc/publish')
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' })
    expect(new Headers(init?.headers).get('origin')).toBe(origin)
    expect(new Headers(init?.headers).get('x-api-key')).toBe(credential)
    expect(JSON.parse(String(init?.body))).toEqual({ locale: 'pl', expectedVersion: 7 })
    const response = String(output.mock.calls.at(-1)?.[0])
    expect(JSON.parse(response)).toMatchObject({ error: { code: 'TRANSPORT_ERROR', outcome: 'unknown' } })
    expect(response).not.toContain(credential)
    expect(response).not.toContain('private upstream detail')
  } finally {
    output.mockRestore()
    fetcher.mockRestore()
    vi.unstubAllEnvs()
  }
})
