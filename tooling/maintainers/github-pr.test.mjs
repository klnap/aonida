import { expect, test } from 'vite-plus/test'
import { linkBody, linkPR } from './github-pr.mjs'
const task = {
  number: 42,
  planningId: 'DX-02',
  claimed: true,
  trusted: true,
  closed: false,
  dependenciesReady: true,
  childrenReady: true,
  prs: [],
}
const repo = { full_name: 'klnap/aonida' }
const pr = {
  number: 80,
  draft: false,
  state: 'open',
  base: { ref: 'main', repo },
  head: { ref: 'feat/example', sha: 'abcd', repo },
  body: 'Details',
}
test('only the final ready main PR may close completed work', () => {
  expect(linkBody(task, pr, true)).toBe('Closes #42 (DX-02)\n\nDetails')
  expect(linkBody(task, { ...pr, body: 'Closes #42\n\nDetails' }, false)).toBe(
    'Refs #42 (DX-02)\n\nDetails',
  )
  for (const patch of [
    { draft: true },
    { base: { ref: 'stack' } },
    { body: 'Fixes #42' },
    { body: 'Resolves: #42' },
  ])
    expect(() => linkBody(task, { ...pr, ...patch }, true)).toThrow()
  for (const patch of [
    { childrenReady: false },
    { dependenciesReady: false },
    { prs: [{ number: 79, state: 'OPEN' }] },
  ])
    expect(() => linkBody({ ...task, ...patch }, pr, true)).toThrow()
})
test('reuses the exact open PR, verifies ownership and avoids duplicate edits', () => {
  let current = pr,
    writes = 0
  const request = (_path, opts) => {
    if (!opts) return [current]
    writes++
    return (current = { ...pr, ...opts.body })
  }
  const options = { branch: pr.head.ref, head: pr.head.sha }
  expect(linkPR(task, options, request).number).toBe(80)
  expect(linkPR(task, options, request).number).toBe(80)
  expect(writes).toBe(1)
  expect(() => linkPR(task, { ...options, head: 'moved' }, request)).toThrow()
})
