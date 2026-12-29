import { execFileSync } from 'node:child_process'
import { api, repo } from './github-api.mjs'
import { createClaims } from './github-claim.mjs'
import { ticket } from './github-ticket.mjs'

function run([action, number, revision, approval, ...extra]) {
  if (!/^[1-9]\d*$/.test(number) || extra.length || (action !== 'recover' && revision))
    throw Error('Expected inspect|acquire|check|release ISSUE or recover ISSUE OID [COMMENT_ID]')
  const cwd = process.cwd()
  const origin = execFileSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' }).trim()
  if (!/^(?:https:\/\/github\.com\/|git@github\.com:)klnap\/aonida(?:\.git)?$/.test(origin))
    throw Error('Run from klnap/aonida')
  const key = 'issue-' + number
  const claims = createClaims({ cwd })
  const handle = process.env.AONIDA_TICKET
  const owner = () => ticket(cwd, key, handle ?? '')
  if (action === 'inspect') return claims.inspect(key)
  if (action === 'check') return claims.assertOwner(key, owner())
  if (action === 'release') return claims.release(key, owner())
  if (action === 'acquire') {
    const issue = api(repo + '/issues/' + number)
    if (issue?.state !== 'open' || issue.pull_request || String(issue.number) !== number)
      throw Error('Expected an open Aonida issue')
    return claims.acquire(key, ticket(cwd, key))
  }
  if (action === 'recover' && revision && (handle || approval))
    return claims.recover(key, ticket(cwd, key), revision, 'reviewed: explicit ownership handoff', {
      previousToken: handle && owner(),
      commentId: Number(approval),
    })
  throw Error('Unknown action or missing recovery evidence')
}

try {
  console.log(JSON.stringify(run(process.argv.slice(2))))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
