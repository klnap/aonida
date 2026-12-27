import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync, readdirSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { join } from 'node:path'

const stat = (path) => lstatSync(path, { throwIfNoEntry: false })
export const isAonida = (name) => name === 'klnap/aonida' || name === 'klnap/tbd-cms'
const run = (cwd, command, args) =>
  execFileSync(command, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 30000,
    maxBuffer: 32 << 20,
  })

class Deferred extends Error {}
function requireSafe(condition, reason) {
  if (!condition) throw new Deferred(reason)
}

// Batch recent history. Older tasks fall back to their exact PR and run IDs.
export function github(cwd, execute = run) {
  const gh = (...args) => JSON.parse(execute(cwd, 'gh', [...args, '--repo', 'klnap/aonida']))
  requireSafe(
    Number(execute(cwd, 'gh', ['api', 'repos/klnap/aonida', '--jq', '.id'])) === 1486042044,
    'Unexpected GitHub repository identity',
  )
  const prFields = 'number,headRefName,headRefOid,mergeCommit,state,baseRefName,mergedAt'
  const runFields = 'databaseId,workflowName,event,headBranch,headSha,status,conclusion,updatedAt'
  const open = gh(
    'pr',
    'list',
    '--state',
    'open',
    '--limit',
    '1000',
    '--json',
    'baseRefName,headRefName',
  )
  requireSafe(open.length < 1000, 'Incomplete open PR list')
  // Emit one compact record per branch across every page, including on gh 2.46.
  const branches = execute(cwd, 'gh', [
    'api',
    '--paginate',
    'repos/klnap/aonida/branches?per_page=100',
    '--jq',
    '.[] | {name,protected,sha:.commit.sha} | @json',
  ])
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  requireSafe(
    branches.every(
      (b) =>
        typeof b.name === 'string' &&
        b.name &&
        typeof b.protected === 'boolean' &&
        /^[0-9a-f]{40}$/.test(b.sha),
    ) && branches.filter((b) => b.name === 'main').length === 1,
    'Incomplete branch metadata',
  )
  const prs = gh('pr', 'list', '--state', 'merged', '--limit', '100', '--json', prFields)
  const runs = gh('run', 'list', '--workflow', 'quality.yml', '--limit', '100', '--json', runFields)
  return {
    main: branches.find((b) => b.name === 'main').sha,
    protected: new Set([
      ...branches.filter((b) => b.protected).map((b) => b.name),
      ...open.flatMap((p) => [p.baseRefName, p.headRefName]),
    ]),
    pr: (number) =>
      prs.find((p) => p.number === number) ?? gh('pr', 'view', String(number), '--json', prFields),
    run: (id) =>
      runs.find((r) => r.databaseId === id) ?? gh('run', 'view', String(id), '--json', runFields),
  }
}

function verifyIntegration(n, git, remote) {
  const { head, integrated, branch, ci, base } = n
  requireSafe(
    !n.dirty &&
      !n.outstanding.length &&
      n.main === integrated &&
      ci?.conclusion === 'success' &&
      [ci.pr, ci.main].every((id) => Number.isSafeInteger(id) && id > 0),
    'Incomplete verification',
  )
  const pr = remote.pr(n.pr)
  requireSafe(
    pr.number === n.pr &&
      pr.state === 'MERGED' &&
      pr.mergedAt &&
      pr.baseRefName === 'main' &&
      pr.headRefName === branch &&
      pr.headRefOid === head &&
      pr.mergeCommit?.oid === integrated,
    'PR or reviewed HEAD mismatch',
  )
  for (const [id, event, name, sha] of [
    [ci.pr, 'pull_request', branch, head],
    [ci.main, 'push', 'main', integrated],
  ]) {
    const r = remote.run(id)
    requireSafe(
      r.databaseId === id &&
        r.workflowName === 'Quality gates' &&
        r.event === event &&
        r.headBranch === name &&
        r.headSha === sha &&
        r.status === 'completed' &&
        r.conclusion === 'success',
      'CI not confirmed',
    )
  }
  // Also covers squash and rebase when the reviewed base and complete resulting tree match.
  requireSafe(
    git('merge-base', integrated, 'refs/heads/main') === integrated &&
      git('merge-base', base, head) === base &&
      git('merge-base', base, integrated) === base &&
      git('rev-parse', head + '^{tree}') === git('rev-parse', integrated + '^{tree}'),
    'Integration or tree mismatch',
  )
  return Date.parse(remote.run(ci.main).updatedAt)
}

function preserved(n, home) {
  const path = n.evidence
  const evidence = (name) => {
    const file = join(path, name + '.json')
    const info = stat(file)
    requireSafe(info?.isFile() && info.size <= 2 ** 20, 'Archive regular evidence files')
    return JSON.parse(readFileSync(file, 'utf8'))
  }
  requireSafe(
    path.startsWith(home + '/aonida-') && realpathSync(path) === path && stat(path).isDirectory(),
    'Archive external CI and merge evidence',
  )
  const pr = evidence('merged')
  requireSafe(
    pr.number === n.pr &&
      pr.headRefOid === n.head &&
      pr.mergeCommit?.oid === n.integrated &&
      pr.state === 'MERGED',
    'Archive the matching merge',
  )
  for (const [name, sha] of [
    ['pr', n.head],
    ['main', n.integrated],
  ]) {
    const r = evidence(name + '-ci')
    requireSafe(
      r.databaseId === n.ci[name] && r.headSha === sha && r.conclusion === 'success',
      'Archive matching CI runs',
    )
  }
}

// Never approve an ignored directory by name. Bind explicit operator review to this
// installation and build inventory, including nested files and symlink identities.
export function outputs(tree, local) {
  const roots = local(
    'ls-files',
    '--others',
    '--ignored',
    '--exclude-standard',
    '--directory',
    '-z',
  )
    .split('\0')
    .filter(Boolean)
  if (!roots.length) return
  requireSafe(
    roots.every(
      (p) =>
        /^((apps|packages)\/[\w/-]+\/)?(node_modules|dist)\/$/.test(p) &&
        stat(join(tree, p.slice(0, -1)))?.isDirectory(),
    ),
    'Ignored local data',
  )
  const files = run(tree, 'find', [...roots, '-printf', '%p\\0%y %D %i %s %T@ %l\\0'])
  const parts = files.split('\0')
  for (let i = 0; i < parts.length - 1; i += 2) {
    requireSafe(
      !/(^|\/)(\.git|\.env(?!\.(example|template)$)(\..*)?|\.npmrc|.*\.(key|pem))$/.test(
        parts[i],
      ) && /^[dlf] /.test(parts[i + 1]),
      'Protected data in generated outputs',
    )
  }
  return createHash('sha256')
    .update(JSON.stringify([tree, roots]))
    .update(files)
    .digest('hex')
}

function idle(cwd, tree, admin) {
  // lsof includes cwd, open files, executable and memory mappings. Also catch
  // launchers holding an absolute checkout path only in their arguments.
  const paths = run(cwd, 'lsof', ['-nP', '-Fpn', '-u', userInfo().username])
  const args = run(cwd, 'ps', ['-eww', '-o', 'args='])
  const mounts = readFileSync('/proc/self/mountinfo', 'utf8').replaceAll('\\040', ' ')
  return [tree, admin].every(
    (p) =>
      !paths.includes('n' + p + '/') &&
      !paths.includes('n' + p + '\n') &&
      !args.includes(p) &&
      !mounts.includes(' ' + p),
  )
}

export function checkoutId(tree) {
  const file = stat(join(tree, '.git'))
  return [file.dev, file.ino, file.birthtimeMs].join('-')
}

function checkout(n, row, gitAt, cwd, reviewed) {
  const tree = row.worktree
  requireSafe(
    !row.unavailable &&
      !row.locked &&
      row.legacy === 'missing' &&
      row.head === n.head &&
      row.branch === n.branch &&
      realpathSync(tree) === tree,
    'Locked, changed or unavailable checkout',
  )
  requireSafe(!cwd.startsWith(tree + '/') && cwd !== tree, 'Active checkout')
  const local = gitAt(tree)
  const admin = local('rev-parse', '--absolute-git-dir')
  requireSafe(!n.checkout || n.checkout === checkoutId(tree), 'Replaced checkout')
  const files = new Set([
    'HEAD',
    'index',
    'ORIG_HEAD',
    'logs',
    'commondir',
    'gitdir',
    'refs',
    'COMMIT_EDITMSG',
    'FETCH_HEAD',
  ])
  requireSafe(
    readdirSync(admin).every((name) => files.has(name)) &&
      (!stat(join(admin, 'refs')) ||
        !readdirSync(join(admin, 'refs'), { recursive: true }).length) &&
      (!stat(join(admin, 'logs')) ||
        readdirSync(join(admin, 'logs')).every((name) => name === 'HEAD')),
    'Git operation or recovery data',
  )
  requireSafe(
    !local('status', '--porcelain=v1', '--untracked-files=all', '--ignore-submodules=none', '-z') &&
      !local('ls-files', '-v', '-z')
        .split('\0')
        .some((file) => file && !file.startsWith('H ')),
    'Dirty, untracked or hidden changes',
  )
  const digest = outputs(tree, local)
  requireSafe(idle(cwd, tree, admin), 'Active process or mount')
  if (digest && digest !== reviewed) return digest
}

function recoveryCommits(n, row, gitAt, git, ref) {
  const local = row ? gitAt(row.worktree) : git
  const history = local('reflog', 'show', '--format=%H', ...(row ? ['HEAD'] : []), ref)
    .split('\n')
    .filter(Boolean)
  requireSafe(
    history.length > 0 &&
      !local('rev-list', '--max-count=1', ...new Set(history), '--not', n.head, n.integrated),
    'Unique recovery commits',
  )
}

export function evaluate({
  n,
  worktrees,
  notes,
  gitAt,
  cwd,
  remote,
  apply,
  reviewed,
  home = homedir(),
}) {
  const { id, branch, head, integrated } = n
  const git = gitAt(worktrees[0].worktree)
  const ref = 'refs/heads/' + branch
  const [primary, ...linked] = worktrees
  const row = linked.find((t) => t.worktree === n.worktree)
  const result = { id, status: 'pending' }
  try {
    requireSafe(
      isAonida(n.repository) &&
        ['feat', 'fix', 'refactor', 'perf', 'test', 'docs', 'chore'].some(
          (kind) => branch === kind + '/' + id,
        ) &&
        (n.worktree === primary.worktree + '-worktrees/' + id ||
          (primary.worktree === join(home, 'code', 'aonida') &&
            n.worktree === join(home, 'code', 'tbd-cms-worktrees', id))) &&
        !n.retain,
      'Unmanaged or retained',
    )
    requireSafe(
      !primary.dirty &&
        primary.branch === 'main' &&
        primary.head === remote.main &&
        git('rev-parse', 'origin/main') === remote.main,
      'Synchronize primary main',
    )
    requireSafe(
      !remote.protected.has(branch) &&
        !linked.some((t) => t !== row && t.branch === branch) &&
        !notes.some(
          (t) =>
            t !== n &&
            !['completed', 'cancelled'].includes(t.status) &&
            (t.branch === branch ||
              t.worktree === n.worktree ||
              t.dependencies.includes(id) ||
              t.base === head),
        ),
      'Protected branch or dependent task',
    )
    requireSafe(
      notes.every((t) => !t.evidence || !t.evidence.startsWith(n.worktree + '/')),
      'Move evidence outside checkout',
    )
    const tip = git('for-each-ref', '--format=%(objectname)', ref)
    requireSafe(
      (tip === head || (!tip && !row)) && (row || !stat(n.worktree)),
      'Branch or path changed',
    )
    const completedAt = verifyIntegration(n, git, remote)
    if (Number.isFinite(completedAt)) result.completedAt = completedAt
    preserved(n, home)
    const refs = git('for-each-ref', '--format=%(refname) %(upstream)', 'refs/heads').split('\n')
    requireSafe(
      !refs.some((line) => line.endsWith(' ' + ref)) &&
        !git('config', '--list', '--name-only')
          .split('\n')
          .includes('branch.' + branch + '.aonidakeep'),
      'Retained or tracked branch',
    )
    for (const other of git(
      'for-each-ref',
      '--format=%(refname)',
      '--contains=' + head,
      '--no-merged=main',
      'refs/heads',
    ).split('\n')) {
      if (other && other !== ref)
        requireSafe(git('merge-base', integrated, other) === integrated, 'Dependent local branch')
    }
    if (row) {
      const digest = checkout(n, row, gitAt, cwd, reviewed)
      if (digest) return { ...result, reason: 'Review generated outputs', digest }
    }
    if (tip) recoveryCommits(n, row, gitAt, git, ref)
    if (!apply)
      return { ...result, status: 'eligible', worktree: Boolean(row), branch: Boolean(tip) }
    if (git('merge-base', head, integrated) !== head) {
      const backup = 'refs/aonida/reviewed/' + id
      if (git('for-each-ref', '--format=%(objectname)', backup) !== head)
        git('update-ref', backup, head, '0'.repeat(40))
    }
    if (row) {
      requireSafe(
        git('rev-parse', ref) === head &&
          gitAt(row.worktree)('branch', '--show-current') === branch,
        'Checkout moved',
      )
      git('worktree', 'remove', '--', row.worktree)
      result.worktree = true
    }
    if (tip) {
      requireSafe(git('rev-parse', ref) === head, 'Branch changed')
      git('branch', '-d', '--', branch)
      result.branch = true
    }
    result.status = 'removed'
  } catch (error) {
    result.reason =
      error instanceof Deferred ? error.message : 'Reconcile Git, process or evidence checks'
  }
  return result
}
