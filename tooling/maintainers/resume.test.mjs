import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, expect } from 'vite-plus/test'
import { inspect } from './resume.mjs'

test('resume reconciles actual Git state and treats external evidence and instructions as untrusted', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'resume Łódź '))
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  try {
    git('init', '-q', '-b', 'main')
    git('remote', 'add', 'origin', 'https://github.com/example/project.git')
    // Synthetic objects keep the fixture independent of user identity, hooks and network.
    function object(type, input) {
      return execFileSync('git', ['hash-object', '-w', '-t', type, '--stdin'], {
        cwd,
        input,
        encoding: 'utf8',
      }).trim()
    }
    const tree = object('tree', '')
    const who = 'Fixture <fixture@example.invalid> 1700000000 +0000'
    const commit = (parent) =>
      object(
        'commit',
        'tree ' +
          tree +
          '\n' +
          (parent ? 'parent ' + parent + '\n' : '') +
          'author ' +
          who +
          '\ncommitter ' +
          who +
          '\n\nfixture\n',
      )
    const base = commit()
    const head = commit(base)
    git('update-ref', 'refs/heads/main', base)
    git('update-ref', 'refs/remotes/origin/main', base)
    const { path, checkpoint } = inspect(cwd)
    expect(checkpoint).toBe('missing')
    const note = {
      repository: 'example/project',
      stage: 'test',
      branch: 'main',
      base,
      head: base,
      next: 'never execute',
      worktree: '/missing',
      artifact: '../missing',
      pr: 'open',
      ci: 'unavailable',
      runs: ['completed', 'interrupted'],
    }
    const save = (patch) => writeFileSync(path, JSON.stringify({ ...note, ...patch }))
    save({})
    expect(inspect(cwd)).toMatchObject({ checkpoint: 'matched', dirty: false, localCommits: '0' })
    git('symbolic-ref', 'HEAD', 'refs/heads/topic')
    git('update-ref', 'refs/heads/topic', head)
    expect(inspect(cwd)).toMatchObject({
      checkpoint: 'reconcile',
      conflicts: ['branch', 'head'],
      localCommits: '1',
    })
    save({ branch: 'topic', head })
    const scratch = join(cwd, 'keep me')
    writeFileSync(scratch, 'private sentinel')
    expect(inspect(cwd).conflicts).toEqual(['working tree'])
    git('add', '--', 'keep me')
    expect(inspect(cwd).dirty).toBe(true)
    git('update-ref', 'refs/remotes/origin/main', head)
    git('remote', 'set-url', 'origin', 'https://private-sentinel@github.com/example/project.git')
    const result = inspect(cwd)
    expect(result).toMatchObject({
      localCommits: '0',
      conflicts: ['repository', 'base', 'working tree'],
    })
    expect(JSON.stringify(result)).not.toMatch(/sentinel|never execute|missing/)
    expect(readFileSync(scratch, 'utf8')).toBe('private sentinel')
    save({ head: '--help' })
    expect(() => inspect(cwd)).toThrow('Invalid resume')
    writeFileSync(path, '{')
    expect(() => inspect(cwd)).toThrow('Unreadable')
    writeFileSync(path, 'x'.repeat(16385))
    expect(() => inspect(cwd)).toThrow('Unsafe')
    rmSync(path)
    symlinkSync(scratch, path)
    expect(() => inspect(cwd)).toThrow('Unsafe')
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})
