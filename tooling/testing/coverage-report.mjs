// One Istanbul JSON report from a single V8 invocation. Never add percentages
// from separately compiled projects or count dist a second time.
import { readFileSync } from 'node:fs'
import { relative } from 'node:path'
import { execFileSync } from 'node:child_process'

const [input = 'coverage/coverage-final.json', base] = process.argv.slice(2)
const files = JSON.parse(readFileSync(input, 'utf8'))
const changed = new Map()
if (base) {
  const sha = execFileSync('git', ['rev-parse', '--verify', '--end-of-options', base + '^{commit}'], { encoding: 'utf8' }).trim()
  const diff = execFileSync('git', ['diff', '-U0', '--no-color', sha, '--', 'packages'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
  let lines
  for (const text of diff.split('\n')) {
    if (text.startsWith('+++ b/')) {
      lines = new Set()
      changed.set(text.slice(6), lines)
    }
    const match = /^@@ [^ ]+ \+(\d+)(?:,(\d+))? @@/.exec(text)
    if (match && lines) for (let i = 0; i < Number(match[2] ?? 1); i++) lines.add(Number(match[1]) + i)
  }
}

const totals = new Map()
function add(group, counters) {
  const row = totals.get(group) ?? Array(8).fill(0)
  counters.forEach((hits, i) => {
    row[i * 2] += hits.filter(count => count > 0).length
    row[i * 2 + 1] += hits.length
  })
  totals.set(group, row)
}
for (const [file, { s, f, b, statementMap }] of Object.entries(files)) {
  const path = relative(process.cwd(), file)
  if (path.startsWith('../')) throw Error('Run from the measured workspace')
  const parts = path.split('/')
  const pkg = parts.slice(0, parts[1] === 'providers' ? 4 : parts[0] === 'scripts' ? 1 : 2).join('/')
  const lines = new Map()
  for (const [id, count] of Object.entries(s)) {
    const line = statementMap[id].start.line
    lines.set(line, Math.max(lines.get(line) ?? 0, count))
  }
  const metrics = [[...lines.values()], Object.values(s), Object.values(f), Object.values(b).flat()]
  add('total', metrics)
  add(pkg, metrics)
  if (pkg === 'packages/modules' || pkg === 'packages/aonida') {
    const domain = path.includes('/dashboard/') ? 'dashboard' : parts[pkg === 'packages/modules' ? 2 : 3]
    add(pkg + ':' + (domain?.includes('.') ? 'root' : domain), metrics)
  }
  if (changed.has(path)) {
    const hits = [...lines].filter(([line]) => changed.get(path).has(line)).map(([, n]) => n)
    if (hits.length) {
      add('changed:' + path, [hits])
      add('changed', [hits])
    }
  }
}
if (!totals.get('total')?.[1]) throw Error('Empty coverage report')
console.log('scope\tlines\tall_lines\tstatements\tall_statements\tfunctions\tall_functions\tbranches\tall_branches')
for (const key of [...totals.keys()].sort()) {
  const row = totals.get(key)
  console.log([key, ...(key.startsWith('changed') ? [...row.slice(0, 2), ...Array(6).fill('-')] : row)].join('\t'))
}
