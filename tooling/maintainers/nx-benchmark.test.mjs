import { describe, expect, test } from 'vite-plus/test'
import { parseOptions, scenarios, summarize } from './nx-benchmark.mjs'

describe('Nx benchmark inputs and summaries', () => {
  test('requires explicit, bounded scenarios and an isolated checkout for full builds', () => {
    expect(() => parseOptions([])).toThrow('Select at least one')
    expect(() => parseOptions(['--scenario', 'unknown'])).toThrow('Unknown scenario')
    expect(() => parseOptions(['--scenario', 'full-build'])).toThrow('--worktree')
    expect(() => parseOptions(['--scenario', 'auth', '--repeat', '21'])).toThrow('--repeat')
    expect(
      parseOptions(['--scenario=auth', '--scenario', 'sdk-build', '--repeat=2']),
    ).toMatchObject({
      scenario: ['auth', 'sdk-build'],
      repeat: 2,
    })
  })

  test('reports median, mean, spread and the observed upper quantile', () => {
    expect(summarize([10, 2, 6, 14])).toEqual({
      count: 4,
      medianMs: 8,
      meanMs: 8,
      standardDeviationMs: Math.sqrt(20),
      minMs: 2,
      maxMs: 14,
    })
    expect(summarize([5])).toMatchObject({ count: 1, medianMs: 5 })
    expect(summarize([5])).not.toHaveProperty('p95Ms')
    expect(summarize(Array.from({ length: 20 }, (_, i) => i + 1)).p95Ms).toBe(19)
    expect(() => summarize([])).toThrow()
    expect(() => summarize([1, Number.NaN])).toThrow()
  })

  test('covers task, full-build and affected development scenarios', () => {
    expect(Object.keys(scenarios)).toEqual([
      'sdk-build',
      'lint',
      'typecheck',
      'test',
      'full-build',
      'auth',
      'dashboard',
      'playground',
      'shared',
      'contract',
      'framework',
      'no-change',
    ])
    for (const name of ['auth', 'dashboard', 'contract', 'framework', 'no-change'])
      expect(scenarios[name].affected).toBeDefined()
    for (const name of ['sdk-build', 'lint', 'typecheck', 'test'])
      expect(scenarios[name].command).toBeTypeOf('function')
  })
})
