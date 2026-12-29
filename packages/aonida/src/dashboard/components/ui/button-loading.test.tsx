// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vite-plus/test'
import { Button, IconButton } from './button.js'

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
    await act(async () => { save!.click(); icon!.click() })
    expect(submit).toHaveBeenCalledTimes(1)
    expect(preview).toHaveBeenCalledTimes(1)

    await render(true)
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
    await act(async () => { save!.click(); icon!.click() })
    expect(submit).toHaveBeenCalledTimes(2)
    expect(preview).toHaveBeenCalledTimes(2)
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})
