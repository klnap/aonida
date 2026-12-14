import { expect, test, vi } from 'vite-plus/test'
import { runManagementCLI } from './index.js'

test.each([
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
