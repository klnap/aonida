// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vite-plus/test'
import type { CompiledDashboardPlanEntry, DashboardPlanMetadata } from './plan.js'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => ({
      'extensionInspector.open': 'Open Dashboard Inspector',
      'extensionInspector.close': 'Close Dashboard Inspector',
      'extensionInspector.title': 'Dashboard Inspector',
      'extensionInspector.label': 'Inspector',
      'extensionInspector.pick': 'Pick target',
      'extensionInspector.search': 'Search targets',
    }[key] ?? key),
  }),
}))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const entry: CompiledDashboardPlanEntry = {
  identity: 'catalog.article-title', owner: 'catalog', id: 'article-title',
  target: 'page.title', operation: 'wrap',
}
const plan: DashboardPlanMetadata = {
  zones: [], owners: ['catalog'], entries: [entry],
  byTarget: new Map([['page.title', [entry]]]),
}

test('Inspector searches and picks a rendered target without activating it, then restores focus', async () => {
  const { DashboardInspector, DashboardInspectorTarget } = await import('./dashboard-inspector.js')
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const activate = vi.fn()

  await act(async () => root.render(createElement(DashboardInspector, { plan, children:
    createElement(DashboardInspectorTarget, { target: 'page.title', entries: [entry], children:
      createElement('button', { type: 'button', onClick: activate }, 'Article title') }),
  })))

  const button = (label: string) => [...host.querySelectorAll('button')]
    .find((candidate) => candidate.getAttribute('aria-label') === label || candidate.textContent?.trim() === label)
  const launcher = button('Open Dashboard Inspector')
  expect(launcher).toBeTruthy()
  await act(async () => { launcher?.click(); await vi.dynamicImportSettled() })
  expect(host.querySelector('[role="dialog"]')).toBeTruthy()

  const search = host.querySelector<HTMLInputElement>('input[aria-label="Search targets"]')
  expect(search).toBeTruthy()
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(search, 'page.title')
    search?.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const target = button('page.title (element · catalog)') ?? button('page.title')
  expect(target).toBeTruthy()
  expect(host.textContent).toContain('page.title')

  const pick = button('Pick target')
  expect(pick).toBeTruthy()
  await act(async () => pick?.click())
  const targetButton = host.querySelector<HTMLButtonElement>('[data-dashboard-inspector-target="page.title"]')
  expect(targetButton).toBeTruthy()
  await act(async () => targetButton?.click())
  expect(activate).not.toHaveBeenCalled()
  expect(targetButton?.style.outline).toBeTruthy()
  await act(async () => pick?.click())

  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  expect(host.querySelector('[role="dialog"]')).toBeTruthy()
  expect(targetButton?.style.outline).toBeTruthy()
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  expect(host.querySelector('[role="dialog"]')).toBeNull()
  expect(document.activeElement).toBe(launcher)

  await act(async () => targetButton?.click())
  expect(activate).toHaveBeenCalledTimes(1)
  await act(async () => root.unmount())
  host.remove()
})

test('the same compiled field replacement explains model changes without exposing record context', async () => {
  const { DashboardInspector } = await import('./dashboard-inspector.js')
  const { DashboardPlanContext, ExtensionPoint } = await import('./injection-zone.js')
  const { compileDashboardPlan } = await import('./plan.js')
  const compiled = compileDashboardPlan([{ id: 'editorial', plan: [{
    id: 'slug', operation: 'replace', target: 'field.control', models: ['article'], fields: ['slug'],
    component: () => createElement('strong', null, 'Article slug'),
  }] }])
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const render = (model: string) => act(async () => {
    root.render(<DashboardInspector plan={compiled}>
      <DashboardPlanContext.Provider value={compiled}>
        <ExtensionPoint name="field.control" context={{ model, field: 'slug', documentId: 'private-sentinel', query: 'private-search' }}>
          <span data-default-control />
        </ExtensionPoint>
      </DashboardPlanContext.Provider>
    </DashboardInspector>)
  })
  await render('article')
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[aria-label="Open Dashboard Inspector"]')?.click()
    await vi.dynamicImportSettled()
  })
  await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="field.control"]')?.click() })
  expect(host.querySelector('strong')?.textContent).toBe('Article slug')
  expect(host.textContent).toContain('extensionInspector.eligible')
  expect(host.textContent).toContain('extensionInspector.composite')
  await render('category')
  expect(host.querySelector('strong')).toBeNull()
  expect(host.textContent).toContain('extensionInspector.mismatch')
  expect(host.textContent).not.toContain('private-')
  await act(async () => root.unmount())
  host.remove()
})

test('Inspector finds mounted field scopes and selects one of several matching hosts', async () => {
  const { DashboardInspector, DashboardInspectorTarget } = await import('./dashboard-inspector.js')
  const compiled: DashboardPlanMetadata = { zones: [], owners: [], entries: [], byTarget: new Map() }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const activate = vi.fn()

  try {
    await act(async () => root.render(<DashboardInspector plan={compiled}>
      {['title', 'slug'].map(field => <DashboardInspectorTarget key={field} target="field.control" entries={[]}
        context={{ model: 'article', field }}>
        <button type="button" data-field={field} onClick={activate}>{field}</button>
      </DashboardInspectorTarget>)}
    </DashboardInspector>))
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[aria-label="Open Dashboard Inspector"]')!.click()
      await vi.dynamicImportSettled()
    })
    const search = host.querySelector<HTMLInputElement>('input[aria-label="Search targets"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(search, 'slug')
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(search.value).toBe('slug')
    expect(host.querySelector('[aria-label="page.aside"]')).toBeNull()
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="field.control"]')!.click())
    const scoped = [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
      .find(button => button.textContent?.includes('article · slug'))!
    expect(scoped).toBeTruthy()
    await act(async () => scoped.click())
    expect(scoped.getAttribute('aria-pressed')).toBe('true')
    expect(host.querySelector<HTMLElement>('[data-field="slug"]')?.style.outline).toBeTruthy()
    expect(host.querySelector<HTMLElement>('[data-field="title"]')?.style.outline).toBe('')
    expect(activate).not.toHaveBeenCalled()
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})
