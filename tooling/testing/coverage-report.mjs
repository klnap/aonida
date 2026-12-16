// One Istanbul JSON report from a single V8 invocation. Never add percentages.
import { readFileSync, writeFileSync } from 'node:fs'
import { changedLines, summarize } from './coverage-data.mjs'

const [input = 'coverage/coverage-final.json', base, inventory] = process.argv.slice(2)
const files = JSON.parse(readFileSync(input, 'utf8'))
const gaps = []
const totals = summarize(files, process.cwd(), base ? changedLines(base) : undefined, (item) => {
  if (!inventory) return
  const risk = /\/(auth|database|execution|api|jobs|workflows)\//.test(item.path)
    ? 'high'
    : 'unassessed'
  gaps.push({
    ...item,
    risk,
    missingBehavior: item.label ?? 'unexecuted line',
    reason: 'No hits in this invocation. Reachability unverified.',
    next: 'Inspect the mapped operation and assert its outcome and side effects.',
  })
})
if (inventory) writeFileSync(inventory, JSON.stringify(gaps) + '\n', { flag: 'wx' })
console.log(
  'scope\tlines\tall_lines\tstatements\tall_statements\tfunctions\tall_functions\tbranches\tall_branches',
)
for (const key of [...totals.keys()].sort()) {
  const row = totals.get(key)
  console.log(
    [key, ...(key.startsWith('changed') ? [...row.slice(0, 2), ...Array(6).fill('-')] : row)].join(
      '\t',
    ),
  )
}
