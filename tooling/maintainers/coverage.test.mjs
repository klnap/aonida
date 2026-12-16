import { expect, test } from 'vite-plus/test'
import { parseDiff, changedLines, summarize, workspacePath } from '../testing/coverage-data.mjs'

const file = (path) => ({
  path,
  s: { 0: 0, 1: 2 },
  statementMap: { 0: { start: { line: 3 } }, 1: { start: { line: 3 } } },
  f: {},
  fnMap: {},
  b: { 0: [1, 0] },
  branchMap: {
    0: {
      type: 'if',
      loc: { start: { line: 3 } },
      locations: [{ start: { line: 3 } }, { start: {} }],
    },
  },
})
test.each([
  ['/repo', 'packages/modules/auth/ż ó.ts', 'packages/modules:auth'],
  ['C:/repo', 'packages/modules/auth/a.ts', 'packages/modules:auth'],
  ['C:/repo', 'packages/providers/storage/local/src/index.ts', 'packages/providers/storage/local'],
  ['/repo', 'packages/aonida/src/dashboard/index.ts', 'packages/aonida:dashboard'],
])('normalizes %s/%s and uses maximum statement hits per line', (root, path, group) => {
  const name = (root + '/' + path).replaceAll('/', root.includes(':') ? '\\' : '/')
  const rows = summarize({ [name]: file(name) }, root, new Map([[path, new Set([3])]]))
  expect(rows.get(group)).toEqual([1, 1, 1, 2, 0, 0, 1, 2])
  expect(rows.get('changed').slice(0, 2)).toEqual([1, 1])
})
test('rejects invalid counters, missing maps, absent sources and escapes', () => {
  for (const name of ['D:/r/a.ts', 'C:/r2/a.ts', 'C:/r/../b', 'C:/r', 'relative.ts'])
    expect(() => workspacePath('C:/r', name)).toThrow()
  expect(() => workspacePath('/repo', '/repo2/a.ts')).toThrow()
  const name = '/repo/packages/a.ts'
  const data = file(name)
  const report = { [name]: data }
  expect(() => summarize({}, '/repo')).toThrow(/Empty/)
  expect(() => summarize(report, '/repo', new Map([['packages/b.ts', new Set([1])]]))).toThrow(
    /absent/,
  )
  expect(
    summarize(report, '/repo', new Map([['packages/a.ts', new Set([2])]])).get('changed'),
  ).toEqual(['N/A', 0])
  for (const count of [-1, 0.5, null, NaN]) {
    data.s[0] = count
    expect(() => summarize(report, '/repo')).toThrow(/Invalid/)
  }
  data.s[0] = 0
  delete data.statementMap
  expect(() => summarize(report, '/repo')).toThrow(/map/)
  expect(() => changedLines('--help')).toThrow()
})

test('Git rename destinations retain spaces and Unicode and deleted lines add no hits', () => {
  const diff = [
    'diff --git a/packages/old.ts b/packages/ż ó.ts',
    'rename from packages/old.ts',
    'rename to packages/ż ó.ts',
    '--- a/packages/old.ts',
    '+++ b/packages/ż ó.ts\t',
    '@@ -1 +1,2 @@',
    '-old',
    '+++ b/not-a-header',
    '+new',
    'diff --git a/packages/deleted.ts b/packages/deleted.ts',
    '--- a/packages/deleted.ts',
    '+++ /dev/null',
  ].join('\n')
  expect(parseDiff(diff)).toEqual(new Map([['packages/ż ó.ts', new Set([1, 2])]]))
})
