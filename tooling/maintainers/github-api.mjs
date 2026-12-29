import { execFileSync } from 'node:child_process'

export const repo = 'repos/klnap/aonida'

// Read only issue and recovery evidence. Keep response bodies and raw errors private.
export function api(endpoint) {
  try {
    return JSON.parse(
      execFileSync('gh', ['api', '--hostname', 'github.com', endpoint], {
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
        timeout: 30000,
      }),
    )
  } catch {
    throw Error('GitHub request failed. Reconcile remote state before retrying.')
  }
}
