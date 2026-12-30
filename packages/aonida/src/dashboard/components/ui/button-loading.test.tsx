// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vite-plus/test'
import { Button, IconButton } from './button.js'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

// These fixtures use a single label reference, an explicit label or plain text.
function buttonName(button: HTMLButtonElement) {
  const id = button.getAttribute('aria-labelledby')
  if (id) return document.getElementById(id)?.textContent
  return button.getAttribute('aria-label') ?? button.textContent
}

test('pending text and icon actions keep their labels and suppress repeat activation', async () => {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const saveLabel = 'Save draft'
  const previewLabel = 'Preview'
  const submit = vi.fn()
  const preview = vi.fn()
  const render = (loading: boolean) => act(async () => {
    root.render(<form onSubmit={event => { event.preventDefault(); submit() }}>
      <Button type="submit" loading={loading}>{saveLabel}</Button>
      <IconButton type="button" aria-label={previewLabel} loading={loading} onClick={preview}>
        <svg aria-hidden="true" />
      </IconButton>
    </form>)
  })
  try {
    await render(false)
    const [save, icon] = host.querySelectorAll('button')
    expect(save!.textContent).toBe(saveLabel)
    expect(icon!.getAttribute('aria-label')).toBe(previewLabel)
    const names = () => Array.from(host.querySelectorAll('button'), buttonName)
    const initialNames = names()
    expect(initialNames).toEqual([saveLabel, previewLabel])
    await act(async () => { save!.click(); icon!.click() })
    expect(submit).toHaveBeenCalledTimes(1)
    expect(preview).toHaveBeenCalledTimes(1)

    await render(true)
    expect(names()).toEqual(initialNames)
    const label = document.getElementById(save!.getAttribute('aria-labelledby')!)
    expect(label?.textContent).toBe(saveLabel)
    expect(icon!.getAttribute('aria-label')).toBe(previewLabel)
    expect(icon!.hasAttribute('aria-labelledby')).toBe(false)
    for (const button of host.querySelectorAll('button')) {
      expect(button.getAttribute('aria-busy')).toBe('true')
      await act(async () => button.click())
    }
    expect(submit).toHaveBeenCalledTimes(1)
    expect(preview).toHaveBeenCalledTimes(1)

    await render(false)
    expect(names()).toEqual(initialNames)
    await act(async () => { save!.click(); icon!.click() })
    expect(submit).toHaveBeenCalledTimes(2)
    expect(preview).toHaveBeenCalledTimes(2)
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})
