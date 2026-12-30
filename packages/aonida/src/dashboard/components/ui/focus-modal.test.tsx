// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vite-plus/test'
import { FocusModal } from './focus-modal.js'
import { Popover } from './popover.js'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

test('Escape closes a popup inside a modal and returns focus to its trigger', async () => {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)

  try {
    await act(async () => root.render(
      <FocusModal open>
        <FocusModal.Content>
          <Popover>
            <Popover.Trigger />
            <Popover.Content>
              <button type="button" />
            </Popover.Content>
          </Popover>
        </FocusModal.Content>
      </FocusModal>,
    ))

    const trigger = document.querySelector<HTMLButtonElement>('[data-slot="popover-trigger"]')
    expect(trigger).toBeTruthy()
    await act(async () => trigger?.click())
    expect(document.querySelector('[data-slot="popover-content"]')).toBeTruthy()

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })

    expect(document.querySelector('[data-slot="popover-content"]')).toBeNull()
    expect(document.querySelector('[data-slot="focus-modal"]')).toBeTruthy()
    expect(document.activeElement).toBe(trigger)
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})
