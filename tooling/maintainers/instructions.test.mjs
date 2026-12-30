import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'
import {
  updateAgentRules,
  InvalidAgentMarkers,
} from '../../packages/aonida/src/application/agent-rules.ts'
import { checkChains, repositoryInstructions } from './instructions.mjs'

test('UTF-8 budget follows directory ancestry, priority and raw line endings', () => {
  const files = new Map([
    ['AGENTS.md', 'a'.repeat(32762)],
    ['a/AGENTS.md', 'shadowed'],
    ['a/AGENTS.override.md', 'é\n'],
    ['a/b/GUIDE.md', 'abc'],
    ['other/AGENTS.md', '123456'],
  ])
  expect(checkChains(files, ['GUIDE.md']).get('a').file).toBe('a/AGENTS.override.md')
  files.set('a/AGENTS.override.md', 'é\r\n')
  expect(() => checkChains(files, ['GUIDE.md'])).toThrow('32769')
  files.set('a/AGENTS.override.md', '')
  expect(() => checkChains(files)).toThrow('a/AGENTS.md')
})

test('repository and starter use the same complete managed block as fresh and upgraded consumers', async () => {
  const files = repositoryInstructions()
  const dir = await mkdtemp(join(tmpdir(), 'aonida-rules-'))
  const path = join(dir, 'AGENTS.md')
  try {
    await updateAgentRules(dir)
    const block = await readFile(path, 'utf8')
    const normalize = (text) => text.replaceAll('\r\n', '\n')
    expect(normalize(files.get('packages/create-aonida/starter/AGENTS.md'))).toBe(block)
    const root = normalize(files.get('AGENTS.md'))
    expect(root.endsWith(block)).toBe(true)
    const begin = block.split('\n')[0]
    const end = block.trimEnd().split('\n').at(-1)
    expect(root.split(begin)).toHaveLength(2)
    expect(root.split(end)).toHaveLength(2)
    for (const broken of [begin, end, block + block, end + begin]) {
      await writeFile(path, broken)
      await expect(updateAgentRules(dir)).rejects.toThrow(InvalidAgentMarkers)
      expect(await readFile(path, 'utf8')).toBe(broken)
    }
    await writeFile(path, 'Owner\n' + begin + '\nold\n' + end + '\nAfter')
    for (let pass = 0; pass < 2; pass++) {
      await updateAgentRules(dir)
      expect(await readFile(path, 'utf8')).toBe('Owner\n' + block + 'After')
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('instruction paths never follow linked ancestors or escape the repository', async () => {
  const { mkdir, symlink } = await import('node:fs/promises')
  const { readGuide } = await import('./instructions.mjs')
  const dir = await mkdtemp(join(tmpdir(), 'guide-'))
  try {
    await mkdir(join(dir, 'root'))
    await writeFile(join(dir, 'AGENTS.md'), 'outside')
    await symlink(dir, join(dir, 'root', 'linked'), 'junction')
    for (const path of [
      'linked/AGENTS.md',
      '../AGENTS.md',
      '/AGENTS.md',
      'C:/AGENTS.md',
      '..\\AGENTS.md',
    ]) {
      expect(() => readGuide(path, join(dir, 'root'))).toThrow(/Unsafe/)
    }
    await mkdir(join(dir, 'root', 'Łódź'))
    await writeFile(join(dir, 'root', 'Łódź', 'AGENTS.md'), 'é\r\n')
    expect(readGuide('Łódź/AGENTS.md', join(dir, 'root'))).toBe('é\r\n')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('repository routing resolves the import and actual maintainer skill from the repository', () => {
  const files = repositoryInstructions()
  expect(files.get('CLAUDE.md')?.trim()).toBe('@AGENTS.md')
  expect(files.has('.agents/skills/aonida-verify/SKILL.md')).toBe(true)
})

test('the Epic form excludes new parents from execution views', async () => {
  const form = await readFile('.github/ISSUE_TEMPLATE/epic.yml', 'utf8')
  expect(form).toMatch(/^labels: \["epic"\]$/m)
  expect(form).toContain('Add sub-issue')
  expect(form).toContain('clear any default Status')
})

test('root guidance and maintenance keep startup, ownership and delivery concise', () => {
  const files = repositoryInstructions()
  const root = files.get('AGENTS.md')
  const framework = files.get('docs/maintainer-framework.md')
  const maintenance = files.get('docs/maintenance.md')
  const quality = files.get('docs/quality-gates.md')
  expect(root).toContain('reply to the maintainer briefly in Polish')
  expect(root).toContain('Use GitHub Project #3 as the only MVP queue')
  expect(root).toContain('Never dispatch or count epics or parents')
  expect(maintenance).toContain('is:issue -label:epic')
  expect(maintenance).toContain('sub_issues_summary.total')
  for (const status of ['Backlog', 'Ready', 'In Progress', 'In Review', 'Blocked', 'Done'])
    expect(root).toContain('**' + status + '**')
  expect(root).toContain('https://github.com/users/klnap/projects/3')
  expect(root).toContain('Own every started issue through Done')
  expect(root).toContain('verification on main')
  expect(root).toContain('<type>/<number>-<description>')
  expect(root).toContain('GitHub Actions')
  expect(root).toContain('### Continuous Integration & Merge Management')
  for (const trigger of ['session start and end', 'immediately after each merge', 'subagent completion', 'CI result', 'before new batches', 'at least every two minutes'])
    expect(root).toContain(trigger)
  expect(root).toContain('docs/maintenance.md#parallel-development')
  expect(maintenance).toContain('oldest eligible PR first')
  expect(maintenance).toContain('verified on main per hour')
  expect(root).toContain('integration coordinator')
  expect(root).toContain('docker info')
  expect(root).toContain('[Testcontainers](docs/quality-gates.md#ownership-and-isolation)')
  expect(quality).toContain('node tooling/testing/run-services.mjs')
  expect(root).toContain('Required to update one candidate at a time')
  for (const command of ['gh pr update-branch', 'gh pr checks', 'gh run view', 'gh pr merge NUMBER --auto --squash'])
    expect(maintenance).toContain(command)
  expect(root).toContain('native auto-merge')
  expect(root).toContain('Merge Queue')
  expect(maintenance).toContain('../AGENTS.md#continuous-integration--merge-management')
  expect(maintenance).toContain('In Progress and In Review')
  expect(root).toContain('docs/maintenance.md#continuous-improvement')
  expect(maintenance).toContain('## Continuous improvement')
  expect(maintenance).toContain('without a separate issue')
  expect(maintenance).toContain('Update the matching issue')
  expect(maintenance).toContain('resume the original task')
  expect(maintenance).toContain('New product scope still requires owner approval')
  expect(root + maintenance).not.toContain('parent Epic and child issue both need owner approval')
  expect(root + maintenance).not.toMatch(/claim\.mjs|coordination\//)
  expect(maintenance).toContain('watch-quality.mjs BRANCH FULL_SHA')
  expect(root).toContain('one isolated worktree per issue')
  expect(maintenance).not.toContain('AONIDA_TICKET')
  expect(framework).toContain('Core provides composable primitives for application domains')
  expect(framework).toContain('Security, authorization, data integrity and transaction guarantees')
  expect(quality).toContain('bun run check:affected --plan --json')
  expect(quality).toContain('GitHub Actions remains responsible for all applicable Level 2 checks.')
  expect(quality).toContain('Do not cache.')
})

test('skill metadata must identify its directory with an unambiguous trigger', async () => {
  const { checkSkill } = await import('./instructions.mjs')
  const path = 'skills/read-docs/SKILL.md'
  const source = '---\nname: read-docs\ndescription: Read installed docs\n---\n'
  expect(checkSkill(path, source.replaceAll('\n', '\r\n'))).toBe('Read installed docs')
  for (const bad of [
    source.replace('read-docs', 'other'),
    source.replace('Read installed docs', ''),
    source.replace('description:', 'name: read-docs\ndescription:'),
  ])
    expect(() => checkSkill(path, bad)).toThrow('Invalid skill')
})

test('installed guidance excludes workspace-only procedures and internal entry points', () => {
  for (const [path, body] of repositoryInstructions()) {
    if (
      !path.startsWith('docs/aonida/') &&
      !path.startsWith('skills/') &&
      path !== 'packages/create-aonida/starter/AGENTS.md'
    )
      continue
    const internal = body.match(
      /AONIDA_TEST_POSTGRES_ADMIN_URL|apps\/playground|packages\/modules\/|aonida\/internal\b|aonida-resume\.json|\.agents\/skills\/aonida-verify|docs\/maintenance\.md/g,
    )
    expect(internal, path).toBeNull()
  }
})
