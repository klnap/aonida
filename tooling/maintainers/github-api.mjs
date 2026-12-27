import { execFileSync } from 'node:child_process'

export const repo = 'repos/klnap/aonida'

// Keep API payloads out of command lines and never echo raw GitHub errors or issue text.
export function api(endpoint, { method, body } = {}) {
  const args = [
    'api',
    '--hostname',
    'github.com',
    endpoint,
    '--method',
    method ?? (body ? 'POST' : 'GET'),
  ]
  if (body) args.push('--input', '-')
  try {
    const output = execFileSync('gh', args, {
      input: body ? JSON.stringify(body) : undefined,
      stdio: ['pipe', 'pipe', 'pipe'],
      encoding: 'utf8',
      maxBuffer: 8 * 1024 ** 2,
      timeout: 30000,
    })
    const response = output ? JSON.parse(output) : null
    if (response?.errors?.length) throw Error()
    return response
  } catch (error) {
    if (
      /INSUFFICIENT_SCOPES|requires.*project|project.*scope/i.test(
        String(error.stdout) + error.stderr,
      )
    )
      throw Error(
        'GitHub Projects needs project access. Check gh auth status and refresh the project scope.',
      )
    throw Error('GitHub request failed. Check access and reconcile remote state before retrying.')
  }
}

export function pages(request, endpoint) {
  const items = []
  for (let page = 1; ; page++) {
    const rows = request(
      endpoint + (endpoint.includes('?') ? '&' : '?') + 'per_page=100&page=' + page,
    )
    if (!Array.isArray(rows)) throw Error('Incomplete GitHub list')
    items.push(...rows)
    if (rows.length < 100) return items
  }
}

const areas = {
  '1D76DB': ['core', 'models', 'modules'],
  '006B75': ['database', 'jobs', 'notifications', 'files', 'cache'],
  '8957E5': ['dashboard', 'ui', 'i18n'],
  B60205: ['auth'],
  '245B38': ['dx', 'tooling'],
}

export function setupRepository(request = api) {
  const labels = pages(request, repo + '/labels')
  const milestones = pages(request, repo + '/milestones?state=all')
  for (const [color, names] of Object.entries(areas)) {
    for (const area of names) {
      const name = 'area:' + area
      if (!labels.some((label) => label.name.toLowerCase() === name))
        request(repo + '/labels', { method: 'POST', body: { name, color } })
    }
  }
  for (const title of ['Framework Architecture', 'Infrastructure', 'Notifications', 'Dashboard']) {
    if (!milestones.some((milestone) => milestone.title.toLowerCase() === title.toLowerCase()))
      request(repo + '/milestones', { method: 'POST', body: { title } })
  }
}
