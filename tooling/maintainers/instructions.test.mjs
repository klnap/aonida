import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { maintainerRoute } from './route.mjs'
import { applicationRoute } from '../../packages/aonida/src/application/task-route.ts'
import { catalogue } from '../../packages/aonida/src/application/offline-catalogue.ts'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'
import {
  updateAgentRules,
  InvalidAgentMarkers,
} from '../../packages/aonida/src/application/agent-rules.ts'
import { checkChains, readGuide, repositoryInstructions } from './instructions.mjs'

test('auth targets require security checks and expansion retains verification', () => {
  const args = ['Dashboard action', 'packages/modules/auth/policy.ts']
  const report = maintainerRoute(args)
  expect(report.results.map(item => item.id)).toContain('security')
  expect(report.checks.some(check => check.includes('authorization.test.ts'))).toBe(true)
  expect(maintainerRoute([...args, '--expand=dashboard']).results.map(item => item.id))
    .toEqual(['dashboard', 'verify', 'checks'])
})

test('compare maintainer routing with the root guide on fixed briefs', async () => {
  const root = await readFile('AGENTS.md', 'utf8')
  const links = [...root.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)].map(match => match[1])
  for (const [brief, relevant] of [
    ['Add a permission-checked approval action to a list', ['SECURITY.md', 'docs/maintainer-dashboard.md']],
    ['review a migration', ['docs/maintainer-framework.md']],
    ['move a test', ['docs/quality-gates.md']],
  ]) {
    const opened = []
    const report = maintainerRoute([brief], process.cwd(), join(process.cwd(), 'packages/aonida'), (path, root) => {
      const text = readGuide(path, root)
      opened.push(path)
      return text
    })
    const required = relevant.concat('.agents/skills/aonida-verify/SKILL.md', 'docs/quality-gates.md')
    for (const [mode, response, paths] of [
      ['root', root, links],
      ['route', JSON.stringify(report), report.results.map(item => item.guidance.split('#')[0])],
    ]) {
      const reads = mode === 'root' ? ['AGENTS.md'] : opened
      if (mode === 'root') for (const path of new Set(paths)) {
        if (!required.includes(path)) continue
        expect((await readFile(path, 'utf8')).length).toBeGreaterThan(0)
        reads.push(path)
      }
      const guidanceFilesOpened = [...new Set(reads)]
      if (mode === 'route') {
        expect(guidanceFilesOpened).toContain('packages/aonida/package.json')
        for (const path of report.scopes.flatMap(scope => scope.instructions).concat(paths))
          expect(guidanceFilesOpened).toContain(path)
      }
      const missing = [...new Set(required)].filter(path => !guidanceFilesOpened.includes(path))
      const rank = paths.findIndex(path => relevant.includes(path))
      console.log(JSON.stringify({ brief, mode, bytes: Buffer.byteLength(response),
        firstRelevant: rank < 0 ? null : rank + 1, guidanceFilesOpened, reads: reads.length, missing }))
      expect(missing).toEqual([])
    }
  }
})

test('routing separates launch instructions, overrides and cross-domain targets', async () => {
  const root = process.cwd()
  const brief = 'Add a permission-checked approval action to a list'
  const top = maintainerRoute([brief, 'packages/aonida/src/cli.ts'])
  const nested = maintainerRoute([brief, 'src/cli.ts'], root, join(root, 'packages/aonida'))
  expect(top.status).toBe('ok')
  expect(nested.results).toEqual(top.results)
  expect(top.results.map(item => item.id)).toEqual(['framework', 'security', 'dashboard', 'interfaces', 'verify', 'checks'])
  expect(nested.checks).toContain('bun run i18n:check')
  expect(nested.checks).toEqual(top.checks)
  expect(nested.checks.join(' ')).toContain('--config coverage.config.ts packages/modules/auth/authorization.test.ts')
  expect(nested.checks.join(' ')).toContain('packages/aonida/src/api/operation-changes.test.mjs')
  const move = maintainerRoute(['move a test', 'src/old.test.ts', 'src/api/new.test.ts'], root, join(root, 'packages/aonida'))
  expect(move.checks).toContain('bun run check:fast --plan --json packages/aonida/src/old.test.ts packages/aonida/src/api/new.test.ts')
  expect(move.checks.join(' ')).not.toContain('authorization.test.ts')
  const sibling = maintainerRoute(['move a test', 'src/old.test.ts', '../modules/auth/new.test.ts'], root, join(root, 'packages/aonida'))
  expect(sibling.status).toBe('ok')
  expect(sibling.scopes[2].scope).toBe('packages/modules/auth/new.test.ts')
  expect(sibling.checks).toContain('bun run check:fast --plan --json packages/aonida/src/old.test.ts packages/modules/auth/new.test.ts')
  expect(maintainerRoute(['model', '../../../outside'], root, join(root, 'packages/aonida')).status).toBe('invalid_arguments')
  expect(maintainerRoute(['resume review']).planning).toBe('#150')
  expect(maintainerRoute(['move a test']).results[0].id).toBe('tests')
  expect(maintainerRoute(['paint a fence']).status).toBe('no_matches')
  expect(maintainerRoute(['change action']).status).toBe('ambiguous')
  expect(maintainerRoute(['model', '../outside']).status).toBe('invalid_arguments')
  const dir = await mkdtemp(join(tmpdir(), 'route-'))
  try {
    await mkdir(join(dir, 'packages/aonida'), { recursive: true })
    await writeFile(join(dir, 'packages/aonida/package.json'), '{"version":"0.0.1"}')
    await writeFile(join(dir, 'AGENTS.md'), 'root')
    await writeFile(join(dir, 'packages/AGENTS.md'), 'private-sentinel')
    await writeFile(join(dir, 'packages/AGENTS.override.md'), 'override')
    await symlink(root, join(dir, 'outside'))
    const report = maintainerRoute([brief, 'packages/aonida', 'outside'], dir, dir)
    expect(report.conflicts).toEqual([{ file: 'packages/AGENTS.override.md', shadowed: 'packages/AGENTS.md' }])
    expect(report.scopes[1].instructions).toEqual(['AGENTS.md', 'packages/AGENTS.override.md'])
    expect(report.missing).toContain('outside/AGENTS.md')
    expect(JSON.stringify(report)).not.toContain('private-sentinel')
    await rm(join(dir, 'packages/aonida/package.json'))
    await rm(join(dir, 'AGENTS.md'))
    const incomplete = maintainerRoute(['review', 'AGENTS.md'], dir, join(dir, 'packages'))
    expect(incomplete.missing).toContain('AGENTS.md')
    expect(incomplete.missing).toContain('packages/aonida/package.json')
    expect(incomplete.checks).toContain('bun run check:agents')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('installed routes reject a parent manifest, linked files, stale guidance and unavailable commands', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'index-'))
  try {
    const root = join(dir, 'node_modules/aonida')
    const app = join(root, 'dist/packages/aonida/src/application')
    const skill = 'dist/docs/skills/aonida-development/SKILL.md'
    const skillFile = join(root, skill)
    await mkdir(app, { recursive: true })
    await mkdir(join(root, 'dist/docs/skills/aonida-development'), { recursive: true })
    const moduleUrl = pathToFileURL(join(app, 'task-route.js')).href
    const commands = ['agents:update', 'config:validate', 'model:create']
    const route = (args = ['list'], available = commands) => applicationRoute(args, available, moduleUrl)
    const manifest = JSON.parse(await readFile('packages/aonida/package.json', 'utf8'))
    const parent = join(dir, 'package.json')
    const local = join(root, 'package.json')
    await writeFile(parent, JSON.stringify(manifest))
    const unavailable = async (status, args, available) => {
      const report = await route(args, available)
      expect(report.status).toBe(status)
      expect(report.trustedChecks).toEqual([])
      expect(report).not.toHaveProperty('update')
      expect(JSON.stringify(report)).not.toContain('bun run')
    }
    await unavailable('package_missing')
    await symlink(parent, local)
    await unavailable('package_missing')
    await rm(local)
    await writeFile(local, JSON.stringify(manifest))
    await unavailable('index_unavailable')
    const file = join(app, 'guidance.json')
    const body = await readFile('docs/aonida/skills/aonida-development/SKILL.md', 'utf8')
    const views = await readFile('docs/aonida/views.md', 'utf8')
    const viewsFile = join(root, 'dist/docs/views.md')
    const documents = [{ name: 'views.md', sha256: createHash('sha256').update(views).digest('hex'), headings: ['Example Usage'], imports: [
      { entry: 'aonida/dashboard', symbol: 'ListView', local: 'ListView', typeOnly: false, line: 8 },
    ] }]
    const index = JSON.stringify({ formatVersion: 2, version: manifest.version, documents,
      catalogueSha256: createHash('sha256').update(JSON.stringify([manifest.version, catalogue])).digest('hex'),
      developmentSkillSha256: createHash('sha256').update(body).digest('hex') })
    const external = join(dir, 'guidance.json')
    await writeFile(external, index)
    await symlink(external, file)
    await unavailable('index_unavailable')
    await rm(file)
    await writeFile(file, index)
    await unavailable('missing_evidence')
    const externalSkill = join(dir, 'SKILL.md')
    await writeFile(externalSkill, body)
    await symlink(externalSkill, skillFile)
    await unavailable('missing_evidence')
    await rm(skillFile)
    await writeFile(skillFile, body + '\nstale')
    await unavailable('missing_evidence')
    await writeFile(skillFile, body)
    const missingView = await route(['list', '--expand=dashboard'])
    expect(missingView).toMatchObject({ status: 'missing_evidence', missing: ['dist/docs/views.md'], results: [], trustedChecks: [] })
    const externalViews = join(dir, 'views.md')
    await writeFile(externalViews, views)
    await symlink(externalViews, viewsFile)
    await unavailable('missing_evidence')
    await rm(viewsFile)
    await writeFile(viewsFile, views + '\nstale')
    await unavailable('missing_evidence')
    await writeFile(viewsFile, views)
    await unavailable('missing_evidence', ['list'], ['agents:update'])
    await unavailable('missing_evidence', ['model'])
    await unavailable('no_matches', ['unknown'])
    const result = await route(['list', '--expand=dashboard'])
    expect(result.status).toBe('ok')
    expect(result.results[0].code).toContain("from 'aonida/dashboard'")
    expect(result.trustedChecks).toEqual(['bun run aonida config:validate --json'])
    await writeFile(local, JSON.stringify({ ...manifest, version: '0.0.1' }))
    await unavailable('index_unavailable', ['list', '--expand=dashboard'])
    await writeFile(file, JSON.stringify({ ...JSON.parse(index), version: '0.0.1' }))
    await unavailable('missing_evidence', ['list', '--expand=dashboard'])
    expect((await route(['list', '--expand=dashboard'])).results).toEqual([])
  } finally { await rm(dir, { recursive: true, force: true }) }
})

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
  expect(root).toContain('Keep `apps/medusa-reference` frozen.')
  expect(root).not.toContain('Freeze features')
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
  expect(root).toContain('docs/maintenance.md#parallel-development')
  expect(maintenance).toContain('oldest eligible PR first')
  expect(root).toContain('Maximize fully accepted issues verified on main')
  expect(root).toContain('Never open a PR, including a draft')
  expect(root).toContain('Partial work never qualifies for In Review or Done')
  expect(root).toContain('Never return unfinished work to Ready because a PR merged')
  for (const guidance of [root, quality, files.get('.agents/skills/aonida-verify/SKILL.md')])
    expect(guidance).toContain('maintenance.md#complete-issue-checks')
  expect(root + maintenance + quality).not.toMatch(/integration coordinator|implementation slots?|at most six implementation|count (?:a )?verified merges?|merged slices|PR updates per merge|at least every two minutes/i)
  expect(root).toContain('docker info')
  expect(root).toContain('[Testcontainers](docs/quality-gates.md#ownership-and-isolation)')
  expect(quality).toContain('node tooling/testing/run-services.mjs')
  expect(root).toContain('Required to update one candidate at a time')
  for (const command of ['gh pr update-branch', 'gh pr checks', 'gh run view', 'gh pr merge NUMBER --auto --squash'])
    expect(maintenance).toContain(command)
  expect(root).toContain('native auto-merge')
  expect(root + maintenance).not.toMatch(/merge queue|merge group/i)
  expect(maintenance).toContain('require a successful `quality` check')
  expect(maintenance).toContain('../AGENTS.md#continuous-integration--merge-management')
  for (const rule of [
    '## Complete issue checks',
    'suspend integration while implementation is incomplete',
    'Measure delivery by the number of fully accepted issues verified on main',
    'Count each issue once',
    'Read the full original issue, acceptance criteria, dependencies and discussion',
    'Verify every acceptance criterion against the actual implementation through its intended entry points',
    'Run required local verification and obtain independent review',
    'Only heavy verification delegated to CI may remain pending',
    'Never submit partial or incremental PRs',
    'must fulfill the entire original issue',
    'Never reduce scope, rewrite acceptance criteria, split issues artificially or create follow-ups',
    'Prioritize unfinished issues',
    'Adapt concurrency and delegation',
    'resume actionable requirements in In Progress',
    'Allowed branch prefixes are `feat`, `fix`, `refactor`, `test`, `docs`, `ci` and `chore`',
  ])
    expect(maintenance).toContain(rule)
  for (const rule of [
    'disposable loopback Mailpit endpoints via `MAILPIT_SMTP_PORT` and `MAILPIT_API_URL`',
    'Dashboard UI browser suites are excluded from automatic required CI',
    'Full local verification does not authorize release',
  ])
    expect(quality).toContain(rule)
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
  expect(root).toContain('Recover and commit relevant unfinished work autonomously')
  for (const guidance of [root, files.get('.agents/skills/aonida-verify/SKILL.md')])
    expect(guidance).toContain('maintenance.md#autonomous-recovery')
  const recovery = maintenance.split('## Autonomous recovery\n')[1]?.split('\n## ')[0]
  for (const rule of [
    'all current and future Aonida task branches, worktrees and uncommitted changes',
    'without asking for ownership confirmation',
    'Before starting or resuming each issue',
    'open, closed and merged PRs',
    'staged, unstaged and untracked changes',
    'Reuse a suitable existing worktree',
    'Check for active writers',
    'Preserve unrelated user edits',
    'stage only relevant changes',
    'integrated or safely preserved',
    'immediately continue independent actionable work',
  ]) expect(recovery).toContain(rule)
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
