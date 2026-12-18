import { dirname, basename, join } from 'node:path/posix'
import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'

export function checkChains(files, fallback = [], limit = 32768) {
  const names = ['AGENTS.override.md', 'AGENTS.md', ...fallback]
  const selected = new Map()
  for (const [file, text] of files) {
    const rank = names.indexOf(basename(file))
    if (rank < 0 || !text.trim()) continue
    const dir = dirname(file)
    if (!selected.has(dir) || rank < selected.get(dir).rank)
      selected.set(dir, { file, rank, bytes: Buffer.byteLength(text) })
  }
  for (const [dir, entry] of selected) {
    let bytes = entry.bytes
    for (let parent = dir; parent !== '.';) {
      parent = dirname(parent)
      bytes += selected.get(parent)?.bytes ?? 0
    }
    if (bytes > limit) throw Error(entry.file + ' instruction chain exceeds budget: ' + bytes)
  }
  return selected
}

export function repositoryInstructions(fallback = []) {
  const names = new Set(['AGENTS.override.md', 'AGENTS.md', ...fallback])
  const files = new Map()
  const paths = execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    { encoding: 'utf8' },
  ).split('\0')
  for (const path of paths) {
    if (!names.has(basename(path))) continue
    if (!lstatSync(path).isFile()) throw Error('Expected regular instruction file: ' + path)
    files.set(path, readFileSync(path, 'utf8'))
  }
  const selected = checkChains(files, fallback)
  if (selected.get('.')?.file !== 'AGENTS.md') throw Error('Root guidance missing or shadowed')
  const root = files.get('AGENTS.md')
  if (Buffer.byteLength(root) > 4096) throw Error('Root AGENTS.md exceeds 4096 bytes')
  for (const path of [
    'docs/maintainer-framework.md',
    'docs/maintainer-interfaces.md',
    'docs/maintainer-dashboard.md',
    'docs/maintenance.md',
    'docs/quality-gates.md',
    'SECURITY.md',
  ]) {
    if (!root.includes('](' + path + ')')) throw Error('Missing root navigation to ' + path)
    files.set(path, readFileSync(path, 'utf8'))
  }
  for (const [file, text] of files) {
    for (const [, target] of text.matchAll(/\]\(([^)#\s]+)/g)) {
      if (/^https?:/.test(target)) continue
      const path = join(dirname(file), target)
      if (path.startsWith('../') || !paths.includes(path) || !lstatSync(path).isFile())
        throw Error(file + ' has broken link ' + target)
    }
  }
  return files
}
