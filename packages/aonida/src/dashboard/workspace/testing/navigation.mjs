import { createRoot } from 'react-dom/client'
import { createElement as h, useEffect } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { DashboardClientContext } from '../../api/dashboard-queries.js'
import { useDashboardProductivity } from '../dashboard-productivity.js'
const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
const model = {
  id: 'articles',
  label: 'Articles',
  publishing: true,
  singleton: false,
  access: { read: true, published: true, trash: true },
}
let bootstrap = {
  models: [model],
  workspaceIdentity: 'actor',
  dashboardSearch: true,
  mutationsAllowed: true,
}
const root = createRoot(document.body.appendChild(document.createElement('div')))
let options = {
  stage: 'draft',
  surface: 'document',
  openedId: 'one',
  documentId: 'one',
  pathname: '/articles/one',
  locale: 'pl',
  navigationLocale: 'pl',
  allLocales: false,
  destinations: [],
  canFavorite: true,
  model,
  navigate(value) {
    out.push(value)
  },
}
const out = (window.out = [])
let delayed = false
const client = {
  recoveryEndpoint: '/api/admin',
  async resolveSearchReferences({ ids, stage }, signal) {
    const answer = { references: ids.map((r) => ({ ...r, stage, available: true, title: r.id })) }
    if (delayed) {
      delayed = false
      return new Promise((resolve) => {
        window.pending = { signal, finish: () => resolve(answer) }
      })
    }
    return answer
  },
}
function App({ params, done }) {
  useEffect(done, [done])
  window.p = useDashboardProductivity(params)
  return h('div', { ref: window.p.targetRef })
}
window.mount = (opts = {}, patch = {}) => {
  options = { ...options, ...opts }
  bootstrap = { ...bootstrap, ...patch }
  let done
  window.committed = new Promise((resolve) => {
    done = resolve
  })
  root.render(
    h(
      QueryClientProvider,
      { client: qc },
      h(
        DashboardClientContext.Provider,
        { value: client },
        h(App, { done, params: { ...options, bootstrap } }),
      ),
    ),
  )
}
window.openRecent = () => {
  delayed = true
  window.p.recents[0].run()
}
window.mount()
