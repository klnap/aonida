import { dirname, basename, join } from 'node:path/posix'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { lstatSync, readFileSync } from 'node:fs'

function regular(path, root) {
  const parts = path.split('/')
  let current = root
  for (const [index, part] of parts.entries()) {
    if (!part || part === '.' || part === '..' || /[\\:]/.test(part))
      throw Error('Unsafe path ' + path)
    current = resolve(current, part)
    const stat = lstatSync(current)
    if (index < parts.length - 1 && stat.isFile())
      throw Object.assign(Error('Not a directory'), { code: 'ENOTDIR' })
    if (index === parts.length - 1 ? !stat.isFile() : !stat.isDirectory())
      throw Error('Unsafe guidance path ' + path)
  }
  return current
}

export function readGuide(path, root = process.cwd()) {
  return readFileSync(regular(path, root), 'utf8')
}

export function checkSkill(path, text) {
  const metadata = text.replaceAll('\r\n', '\n').match(/^---\n([\s\S]+?)\n---\n/)?.[1] ?? ''
  const name = basename(dirname(path))
  const names = [...metadata.matchAll(/^name: (.*)$/gm)]
  const descriptions = [...metadata.matchAll(/^description: (.*)$/gm)]
  const description = descriptions[0]?.[1].trim()
  if (
    names.length !== 1 ||
    names[0][1] !== name ||
    !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) ||
    name.length > 64 ||
    descriptions.length !== 1 ||
    !description ||
    description.length > 1024
  )
    throw Error('Invalid skill metadata in ' + path)
  return description
}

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

export const navigation = [
  '.agents/skills/aonida-verify/SKILL.md',
  'docs/maintainer-framework.md',
  'docs/maintainer-interfaces.md',
  'docs/maintainer-dashboard.md',
  'docs/maintenance.md',
  'docs/quality-gates.md',
  'SECURITY.md',
]
const skillGuide = (path) => /^(?:\.agents\/|docs\/aonida\/)?skills\/[^/]+\/SKILL\.md$/.test(path)
const installedGuide = (path) => /^docs\/aonida\/[^/]+\.md$/.test(path)
const agentGuide = (path) => ['AGENTS.override.md', 'AGENTS.md'].includes(basename(path))

export function guidanceInput(path) {
  return agentGuide(path) || skillGuide(path) || installedGuide(path) || navigation.includes(path) ||
    path.startsWith('.agents/') || [
      'CLAUDE.md', 'package.json', 'tooling/maintainers/instructions.mjs',
      'tooling/maintainers/instructions.test.mjs', 'tooling/maintainers/route.mjs',
      'packages/aonida/src/application/task-route.ts', 'packages/aonida/src/application/agent-rules.ts',
    ].includes(path)
}

export function repositoryInstructions(fallback = []) {
  const workspace = resolve(import.meta.dirname, '../..')
  const files = new Map()
  const paths = execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    { encoding: 'utf8', cwd: workspace },
  ).split('\0')
  for (const path of paths) {
    if (!agentGuide(path) && !fallback.includes(basename(path))) continue
    files.set(path, readGuide(path, workspace))
  }
  const selected = checkChains(files, fallback)
  if (selected.get('.')?.file !== 'AGENTS.md') throw Error('Root guidance missing or shadowed')
  const root = files.get('AGENTS.md')
  if (Buffer.byteLength(root) > 4096) throw Error('Root AGENTS.md exceeds 4096 bytes')
  const scripts = JSON.parse(readGuide('package.json', workspace)).scripts
  for (const [, script] of root.split('<!-- BEGIN:')[0].matchAll(/`bun run ([a-z:-]+)`/g))
    if (!Object.hasOwn(scripts, script)) throw Error('Missing root script ' + script)
  const bridge = readGuide('CLAUDE.md', workspace)
  if (bridge.trim() !== '@AGENTS.md' || /^@/m.test(root))
    throw Error('Invalid or recursive Claude import')
  files.set('CLAUDE.md', bridge)
  const descriptions = new Set()
  for (const path of paths.filter(skillGuide)) {
    const text = readGuide(path, workspace)
    const description = checkSkill(path, text)
    if (descriptions.has(description)) throw Error('Duplicate skill description ' + path)
    descriptions.add(description)
    files.set(path, text)
  }
  for (const path of navigation) {
    if (!root.includes('](' + path + ')')) throw Error('Missing root navigation to ' + path)
    files.set(path, readGuide(path, workspace))
  }
  for (const path of paths.filter(installedGuide))
    files.set(path, readGuide(path, workspace))
  for (const [file, text] of files) {
    for (const [, target] of text
      .replace(/^```[^\n]*\n[\s\S]*?^```/gm, '')
      .matchAll(/\]\(([^)#\s]+)/g)) {
      if (/^(https?:|mailto:)/.test(target)) continue
      if (target.startsWith('/')) throw Error('Unsafe link ' + target)
      const path = join(dirname(file), target)
      if (file.startsWith('docs/aonida/') && !path.startsWith('docs/aonida/'))
        throw Error('Link outside installed documentation in ' + file)
      if (path.startsWith('../') || !paths.includes(path))
        throw Error(file + ' has broken link ' + target)
      regular(path, workspace)
    }
  }
  return files
}
