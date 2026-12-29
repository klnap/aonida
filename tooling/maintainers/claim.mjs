import { execFileSync } from 'node:child_process'
import { api, repo } from './github-api.mjs'
import { createClaims } from './github-claim.mjs'
import { localOwner } from './github-ticket.mjs'

try {
  const [action, number, approval, ...extra] = process.argv.slice(2)
  if (
    !['start', 'release', 'handoff'].includes(action) ||
    !/^[1-9]\d*$/.test(number) ||
    extra.length ||
    (approval !== undefined && (action !== 'handoff' || !/^[1-9]\d*$/.test(approval)))
  )
    throw Error('Expected start|release ISSUE or handoff ISSUE [OWNER_COMMENT_ID]')
  const cwd = process.cwd()
  const origin = execFileSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' }).trim()
  if (!/^(?:https:\/\/github\.com\/|git@github\.com:)klnap\/aonida(?:\.git)?$/.test(origin))
    throw Error('Run from klnap/aonida')
  const issue = api(repo + '/issues/' + number)
  const expected = action === 'release' ? 'closed' : 'open'
  if (issue?.state !== expected || issue.pull_request || String(issue.number) !== number)
    throw Error('Expected issue state ' + expected)
  const key = 'issue-' + number
  const local = (hash) => localOwner(cwd, key, hash, action)
  console.log(createClaims({ cwd }).work(key, action, local, Number(approval)))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
