import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

// Only inspect a trusted checkout. Never pass checkpoint values to Git or follow artifact paths.
export function inspect(cwd) {
  const git = (...args) =>
    execFileSync('git', ['--no-optional-locks', ...args], { cwd, encoding: 'utf8' }).trimEnd()
  const directory = git('rev-parse', '--path-format=absolute', '--git-common-dir')
  const path = join(directory, 'aonida-resume.json')
  const head = git('rev-parse', 'HEAD')
  const branch = git('branch', '--show-current')
  const dirty = Boolean(git('status', '--porcelain=v1', '--untracked-files=normal'))
  const main = git('for-each-ref', '--format=%(objectname)', 'refs/remotes/origin/main')
  const state = {
    path,
    head,
    branch,
    dirty,
    main: main || null,
    localCommits: main ? git('rev-list', '--count', 'origin/main..HEAD') : null,
  }
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return { ...state, checkpoint: 'missing' }
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 16384)
    throw Error('Unsafe or oversized resume file')
  let note
  try {
    note = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    throw Error('Unreadable resume file')
  }
  if (
    !note ||
    !['repository', 'stage', 'branch', 'base', 'head', 'next'].every(
      (key) => typeof note[key] === 'string' && note[key].trim(),
    ) ||
    ![note.base, note.head].every((id) => /^[a-f0-9]{40}$/.test(id))
  )
    throw Error('Invalid resume fields')
  // Do not display origin URLs. They may contain credentials.
  const origin = git('remote').split('\n').includes('origin')
    ? git('remote', 'get-url', 'origin')
    : ''
  const identity =
    /^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(origin)?.[1]
  const conflicts = []
  if (!identity || identity !== note.repository) conflicts.push('repository')
  if (note.branch !== branch) conflicts.push('branch')
  if (note.head !== head) conflicts.push('head')
  if (note.base !== main) conflicts.push('base')
  if (dirty) conflicts.push('working tree')
  return { ...state, checkpoint: conflicts.length ? 'reconcile' : 'matched', conflicts }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(inspect(process.cwd()), null, 2))
