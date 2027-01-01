// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { I18nextProvider } from 'react-i18next'
import { expect, test, vi } from 'vite-plus/test'
import { createDashboardI18n } from '../i18n/runtime.js'
import { DropHandle, DropSurface, DropZone } from './drop-surface.js'
import type { DropSource, DropTarget } from './drop-operation.js'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

test('changing accounts cancels the pending drop and clears the previous account preview', async () => {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const pending = Promise.withResolvers<void>()
  const commit = vi.fn<DropSource['commit']>(() => pending.promise)
  const target: DropTarget = {
    identity: { kind: 'folder', id: 'later' }, intent: 'assign', label: 'Read later', accepts: () => true,
  }
  const i18n = createDashboardI18n()
  const render = (account: string) => act(async () => {
    root.render(<I18nextProvider i18n={i18n}><DropSurface scope={account}>
      <DropHandle source={{ items: [{ kind: 'article', id: account }], intents: ['assign'], label: account, commit }} />
      <DropZone target={target}>{target.label}</DropZone>
    </DropSurface></I18nextProvider>)
  })
  try {
    await render('First account selection')
    const button = host.querySelector('button')!
    await act(async () => button.click())
    const destination = host.querySelector('[data-drop-compatible]')!
    vi.spyOn(destination, 'getClientRects').mockReturnValue([new DOMRect(0, 0, 100, 30)] as unknown as DOMRectList)
    Object.assign(destination, { scrollIntoView: vi.fn() })
    const press = (key: string) => act(async () => {
      button.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    })
    await press('ArrowDown')
    await press('Enter')
    expect(commit).toHaveBeenCalledTimes(1)
    expect(button.getAttribute('aria-busy')).toBe('true')

    await render('Second account selection')
    expect(commit.mock.calls[0]![1].aborted).toBe(true)
    expect(button.getAttribute('aria-pressed')).toBe('false')
    expect(host.textContent).not.toContain('First account selection')

    await act(async () => pending.resolve())
    expect(host.querySelector('[role="status"]')?.textContent).toBe('')
    expect(commit).toHaveBeenCalledTimes(1)
  } finally {
    pending.resolve()
    await act(async () => root.unmount())
    host.remove()
  }
})
