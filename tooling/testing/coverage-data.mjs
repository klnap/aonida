import { posix, win32 } from 'node:path'
import { execFileSync } from 'node:child_process'

export function workspacePath(root, file) {
  const path = /^[A-Za-z]:[\\/]|^\\\\/.test(root) ? win32 : posix
  if (!path.isAbsolute(file) || (path === win32 && !/^[A-Za-z]:[\\/]|^\\\\/.test(file)))
    throw Error('Expected absolute coverage path: ' + file)
  const name = path.relative(root, file).replaceAll('\\', '/')
  if (!name || name === '..' || name.startsWith('../') || win32.isAbsolute(name))
    throw Error('Outside measured workspace: ' + file)
  return name
}

export function changedLines(base, cwd = process.cwd()) {
  const git = (...args) =>
    execFileSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
  const sha = git('rev-parse', '--verify', '--end-of-options', base + '^{commit}').trim()
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha)) throw Error('Invalid revision')
  const diff = git(
    '-c',
    'core.quotePath=false',
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '-M',
    '-U0',
    '--no-color',
    '--dst-prefix=b/',
    '--diff-filter=ACMRT',
    sha,
    '--',
    'packages',
  )
  return parseDiff(diff)
}

export function parseDiff(diff) {
  const files = new Map()
  let lines
  let header = false
  for (const text of diff.split('\n')) {
    if (text.startsWith('diff --git ')) {
      lines = undefined
      header = true
    } else if (header && text.startsWith('+++ ')) {
      if (text === '+++ /dev/null') {
        header = false
        lines = new Set()
        continue
      }
      if (!text.startsWith('+++ b/')) throw Error('Unsupported quoted Git path: ' + text)
      header = false
      lines = new Set()
      files.set(text.slice(6).replace(/\t$/, ''), lines)
    } else if (text.startsWith('@@ ')) {
      const match = /^@@ [^ ]+ \+(\d+)(?:,(\d+))? @@/.exec(text)
      if (!lines || !match) throw Error('Unsupported Git hunk')
      for (let i = 0; i < Number(match[2] ?? 1); i++) lines.add(Number(match[1]) + i)
    }
  }
  return files
}

export function summarize(files, root, changed, gap = () => {}) {
  const totals = new Map()
  function add(group, counters) {
    const row = totals.get(group) ?? Array(8).fill(0)
    counters.forEach((hits, i) => {
      row[i * 2] += hits.filter((count) => count > 0).length
      row[i * 2 + 1] += hits.length
    })
    totals.set(group, row)
  }
  const seen = new Set()
  for (const [file, data] of Object.entries(files)) {
    const path = workspacePath(root, file)
    if (seen.has(path) || workspacePath(root, data.path) !== path)
      throw Error('Conflicting file: ' + path)
    seen.add(path)
    const parts = path.split('/')
    const pkg = parts
      .slice(0, parts[1] === 'providers' ? 4 : parts[0] === 'scripts' ? 1 : 2)
      .join('/')
    const domain = path.includes('/dashboard/')
      ? 'dashboard'
      : parts[pkg === 'packages/modules' ? 2 : 3]
    const group = domain && !domain.includes('.') ? domain : 'root'
    const lines = new Map()
    const { s, f, b, statementMap, fnMap, branchMap } = data
    function record(metric, loc, count, label) {
      if (
        !Number.isSafeInteger(loc?.line) ||
        loc.line < 1 ||
        !Number.isSafeInteger(count) ||
        count < 0
      )
        throw Error('Invalid ' + metric + ' coverage in ' + path)
      if (!count) gap({ package: pkg, domain: group, path, metric, ...loc, label })
    }
    for (const [map, counts] of [
      [statementMap, s],
      [fnMap, f],
      [branchMap, b],
    ]) {
      if (!map || !counts || Object.keys(map).length !== Object.keys(counts).length)
        throw Error('Missing or inconsistent coverage map: ' + path)
    }
    for (const [id, count] of Object.entries(s)) {
      const loc = statementMap[id]?.start
      record('statement', loc, count, id)
      lines.set(loc.line, Math.max(lines.get(loc.line) ?? 0, count))
    }
    for (const [line, count] of lines) record('line', { line }, count)
    for (const [id, count] of Object.entries(f))
      record('function', fnMap[id]?.loc?.start, count, fnMap[id]?.name)
    for (const [id, counts] of Object.entries(b)) {
      const branch = branchMap[id]
      if (!Array.isArray(counts) || counts.length !== branch?.locations?.length)
        throw Error('Invalid branches: ' + path)
      counts.forEach((count, i) =>
        record(
          'branch',
          branch.locations[i]?.start?.line ? branch.locations[i].start : branch.loc?.start,
          count,
          branch.type + ':' + id + ':' + i,
        ),
      )
    }
    const metrics = [
      [...lines.values()],
      Object.values(s),
      Object.values(f),
      Object.values(b).flat(),
    ]
    add('total', metrics)
    add(pkg, metrics)
    if (pkg === 'packages/modules' || pkg === 'packages/aonida') add(pkg + ':' + group, metrics)
    if (changed?.has(path)) {
      const hits = [...lines].filter(([line]) => changed.get(path).has(line)).map(([, n]) => n)
      if (hits.length) {
        add('changed:' + path, [hits])
        add('changed', [hits])
      }
    }
  }
  if (!totals.get('total')?.[1]) throw Error('Empty coverage report')
  if (changed) {
    for (const [path, lines] of changed) {
      if (
        lines.size &&
        /\.[cm]?[jt]sx?$/.test(path) &&
        !/(?:^|\/)(?:postgres-test|tests?|dist)\/|\.(?:test|spec|type-test|config|d)\./.test(
          path,
        ) &&
        !seen.has(path)
      )
        throw Error('Changed source absent from coverage: ' + path)
    }
    if (!totals.has('changed')) totals.set('changed', ['N/A', 0])
  }
  return totals
}
