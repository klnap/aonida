import { expect, test } from 'vite-plus/test'
import { setupRepository, repo } from './github-api.mjs'

test('repository setup respects existing names across pages, closed milestones and repeat runs', () => {
  const labels = Array.from({ length: 100 }, (_, i) => ({ name: 'existing' + i }))
  labels.push({ name: 'Area:DX', color: 'ffffff' })
  const milestones = [{ title: 'Dashboard', state: 'closed' }]
  let writes = 0
  function request(path, { body } = {}) {
    const list = path.startsWith(repo + '/labels') ? labels : milestones
    if (body) {
      writes++
      list.push(body)
    } else {
      const page = Number(new URL(path, 'https://api.github.com/').searchParams.get('page'))
      return list.slice((page - 1) * 100, page * 100)
    }
  }
  setupRepository(request)
  setupRepository(request)
  expect(writes).toBe(16)
  expect(labels).toHaveLength(114)
  expect(milestones).toHaveLength(4)
  expect(milestones.every((item) => !item.due_on)).toBe(true)
})
