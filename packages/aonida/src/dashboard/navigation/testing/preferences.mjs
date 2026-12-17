import { createRoot } from 'react-dom/client'
import { createElement as h, useState } from 'react'
import { useDashboardNavigationState } from '../dashboard-navigation-state.js'
const sections = [
  { id: 'desk', destinations: ['articles', 'news'] },
  { id: 'manage', destinations: ['roles', 'access'] },
]
function Shell() {
  const [scope, account] = useState('first')
  const [current, visit] = useState()
  window.shell = { account, visit, nav: useDashboardNavigationState(scope, sections, current) }
  return null
}
createRoot(document.body.appendChild(document.createElement('main'))).render(h(Shell))
