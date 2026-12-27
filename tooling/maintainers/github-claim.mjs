import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { api, repo } from './github-api.mjs'

const productionRemote = 'https://github.com/klnap/aonida.git'
const tokenPrefix = 'aonida-coordination-v1\0'
const refFor = (key) => {
  if (!/^issue-[1-9][0-9]*$/.test(key) && !/^planning-[A-Z0-9][A-Z0-9._-]{0,62}$/.test(key)) {
    throw new Error('Invalid coordination key')
  }
  return `refs/heads/coordination/${key}`
}
const tokenHash = (key, token) => {
  if (typeof token !== 'string' || Buffer.byteLength(token) < 32) {
    throw new Error('A random local token of at least 32 bytes is required')
  }
  return createHash('sha256')
    .update(tokenPrefix + key + '\0' + token)
    .digest('hex')
}

// Exceptional lost-ticket recovery requires an explicit owner decision tied
// to this exact public revision. Never interpret arbitrary discussion as a command.
export function recoveryApproved(key, oid, commentId, request = api) {
  if (!/^issue-[1-9][0-9]*$/.test(key) || !Number.isSafeInteger(commentId) || commentId < 1)
    return false
  const comment = request(repo + '/issues/comments/' + commentId)
  return (
    comment?.user?.login === 'klnap' &&
    comment.issue_url === 'https://api.github.com/' + repo + '/issues/' + key.slice(6) &&
    comment.body === 'Approve reservation recovery at ' + oid
  )
}

export function createClaims({ cwd, remote } = {}) {
  if (!cwd) throw new Error('A repository working directory is required')
  const tree = resolve(cwd)
  const target = remote ?? productionRemote
  if (remote) {
    const bare = git(tree, ['--git-dir', resolve(remote), 'rev-parse', '--is-bare-repository'])
    if (bare !== 'true') throw new Error('Test remotes must be local bare repositories')
  }

  function git(directory, args, options = {}) {
    try {
      return execFileSync('git', args, {
        cwd: directory,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
        ...options,
      }).trim()
    } catch (error) {
      throw new Error('Git coordination operation failed', { cause: error })
    }
  }

  function remoteHead(ref) {
    const listing = git(tree, ['ls-remote', '--refs', target, ref])
    if (!listing) return null
    const match = /^([0-9a-f]{40,64})\s+(.+)$/.exec(listing)
    if (!match || match[2] !== ref) throw new Error('Invalid coordination ref response')
    const localRef = `refs/aonida/coordination/fetch/${randomUUID()}`
    try {
      git(tree, ['fetch', '--no-tags', target, `${ref}:${localRef}`])
      const fetched = git(tree, ['rev-parse', localRef])
      if (fetched !== match[1]) throw new Error('Coordination ref changed during fetch')
      return fetched
    } finally {
      try {
        git(tree, ['update-ref', '-d', localRef])
      } catch {
        // A failed cleanup only leaves a private local fetch ref.
      }
    }
  }

  function readState(oid) {
    if (!oid) return null
    const names = git(tree, ['ls-tree', '-r', '--name-only', oid]).split('\n').filter(Boolean)
    if (names.length !== 1 || names[0] !== 'claim.json') {
      throw new Error('Invalid coordination state tree')
    }
    let state
    try {
      state = JSON.parse(git(tree, ['show', `${oid}:claim.json`]))
    } catch (error) {
      throw new Error('Invalid coordination state', { cause: error })
    }
    if (
      state?.version !== 1 ||
      !['held', 'released', 'bound'].includes(state.state) ||
      !/^[0-9a-f]{64}$/.test(state.ownerHash ?? '') ||
      (state.state === 'bound'
        ? !Number.isSafeInteger(state.number) || state.number < 1
        : Object.hasOwn(state, 'number'))
    ) {
      throw new Error('Invalid coordination state')
    }
    return state
  }

  function snapshot(key) {
    const ref = refFor(key)
    const oid = remoteHead(ref)
    return { ref, oid, state: readState(oid) }
  }

  function publish(ref, previous, state) {
    for (const variable of ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT']) {
      const ident = git(tree, ['var', variable])
      const email = /<([^<>]+)>/.exec(ident)?.[1]
      if (!email || !/^[^<>\s]+@users\.noreply\.github\.com$/.test(email)) {
        throw new Error('Git author and committer must use GitHub noreply addresses')
      }
    }
    const blob = git(tree, ['hash-object', '-w', '--stdin'], {
      input: JSON.stringify(state) + '\n',
    })
    const treeOid = git(tree, ['mktree'], { input: `100644 blob ${blob}\tclaim.json\n` })
    const args = ['commit-tree', treeOid]
    if (previous) args.push('-p', previous)
    args.push('-m', 'Update Aonida coordination claim')
    const oid = git(tree, args)
    try {
      git(tree, ['push', target, `${oid}:${ref}`])
    } catch (error) {
      throw new Error('Coordination update rejected or unavailable; inspect before retrying', {
        cause: error,
      })
    }
    if (remoteHead(ref) !== oid) {
      throw new Error('Coordination update could not be confirmed; inspect before retrying')
    }
    return oid
  }

  return {
    inspect(key) {
      const { oid, state } = snapshot(key)
      return state
        ? { state: state.state, oid, ...(state.state === 'bound' ? { number: state.number } : {}) }
        : null
    },
    acquire(key, token) {
      const { ref, oid, state } = snapshot(key)
      if (state && state.state !== 'released') throw new Error('Coordination key is already held')
      return publish(ref, oid, { version: 1, state: 'held', ownerHash: tokenHash(key, token) })
    },
    assertOwner(key, token) {
      const { state } = snapshot(key)
      if (!state || state.state === 'released' || state.ownerHash !== tokenHash(key, token)) {
        throw new Error('Coordination ownership could not be confirmed')
      }
      return true
    },
    release(key, token) {
      const { ref, oid, state } = snapshot(key)
      if (!state || state.state !== 'held' || state.ownerHash !== tokenHash(key, token)) {
        throw new Error('Only the current holder can release this coordination key')
      }
      return publish(ref, oid, { version: 1, state: 'released', ownerHash: state.ownerHash })
    },
    recover(key, token, expectedOid, reason, { previousToken, commentId } = {}) {
      const { ref, oid, state } = snapshot(key)
      if (
        !oid ||
        oid !== expectedOid ||
        !state ||
        state.state !== 'held' ||
        typeof reason !== 'string' ||
        !/^reviewed:\s+.{12,}$/s.test(reason.trim())
      ) {
        throw new Error('Recovery requires the current held oid and an explicit reviewed reason')
      }
      const holder = previousToken && state.ownerHash === tokenHash(key, previousToken)
      if (!holder && (remote || !recoveryApproved(key, oid, commentId)))
        throw Error('Recovery requires the previous ticket or explicit repository owner approval')
      return publish(ref, oid, { version: 1, state: 'held', ownerHash: tokenHash(key, token) })
    },
    bind(key, token, number) {
      if (!key.startsWith('planning-'))
        throw new Error('Only planning keys can bind an issue number')
      if (!Number.isSafeInteger(number) || number < 1) throw new Error('Invalid issue number')
      const { ref, oid, state } = snapshot(key)
      if (!state || state.state !== 'held' || state.ownerHash !== tokenHash(key, token)) {
        throw new Error('Only the current holder can bind an issue number')
      }
      return publish(ref, oid, { version: 1, state: 'bound', ownerHash: state.ownerHash, number })
    },
  }
}
