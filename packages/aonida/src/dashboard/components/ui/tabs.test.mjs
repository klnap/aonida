// @vitest-environment jsdom
import { act, createElement as h } from 'react'
import { expect, test, vi } from 'vite-plus/test'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { Tabs } from './tabs.tsx'

test('shorthand Tabs renders a labelled keyboard primitive per named panel', () => {
  const html = renderToStaticMarkup(h(Tabs, { default: 'seo' },
    h(Tabs.Tab, { name: 'general', label: 'General', children: h('p', null, 'Fields') }),
    h(Tabs.Tab, { name: 'seo', label: 'SEO', children: h('p', null, 'Search') }),
  ))
  expect(html).toContain('role="tablist"')
  expect(html).toContain('role="tab"')
  expect(html).toContain('SEO')
  expect(html).toContain('Search')
})

test('controlled Tabs accepts the requested active value', () => {
  const html = renderToStaticMarkup(h(Tabs, { value: 'second', onChange() {} },
    h(Tabs.Tab, { name: 'first', label: 'First', children: 'One' }),
    h(Tabs.Tab, { name: 'second', label: 'Second', children: 'Two' }),
  ))
  expect(html).toContain('aria-selected="true"')
})


test('legacy compound Tabs preserves value, onValueChange and arbitrary children', () => {
  const html = renderToStaticMarkup(h(Tabs, { value: 'old', onValueChange() {} },
    h(Tabs.List, null, h(Tabs.Trigger, { value: 'old' }, 'Old'), h(Tabs.Trigger, { value: 'new' }, 'New')),
    h(Tabs.Content, { value: 'old' }, h('p', null, 'Existing content')),
    h(Tabs.Content, { value: 'new' }, 'Next'),
  ))
  expect(html).toContain('Existing content')
  expect(html).toContain('aria-selected="true"')
})

test('advanced compound Tabs supports Tab values and Panel refs', () => {
  const ref = { current: null }
  const html = renderToStaticMarkup(h(Tabs.Root, { defaultValue: 'advanced' },
    h(Tabs.List, null, h(Tabs.Tab, { value: 'advanced' }, 'Advanced')),
    h(Tabs.Panel, { ref, value: 'advanced' }, 'Panel body'),
  ))
  expect(html).toContain('role="tab"')
  expect(html).toContain('Panel body')
})

test('shorthand defaults to the first enabled tab', () => {
  const html = renderToStaticMarkup(h(Tabs, null,
    h(Tabs.Tab, { name: 'disabled', label: 'Unavailable', disabled: true, children: 'No' }),
    h(Tabs.Tab, { name: 'ready', label: 'Ready', children: 'Yes' }),
  ))
  expect(html).toContain('aria-selected="true"')
  expect(html).toContain('Yes')
})

test('ambiguous and duplicate shorthand declarations fail explicitly', () => {
  const panel = h(Tabs.Tab, { name: 'one', label: 'One' }, 'Text')
  expect(() => renderToStaticMarkup(h(Tabs, null, panel, h(Tabs.List)))).toThrow(/either/)
  expect(() => renderToStaticMarkup(h(Tabs, null, panel, panel))).toThrow(/unique/)
})

test('horizontal tabs preserve activation mode and do not submit their enclosing form', async () => {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const manualChange = vi.fn()
  const automaticChange = vi.fn()
  const submit = vi.fn()
  const render = (activationMode, onChange) => act(async () => root.render(
    h('form', {
      onSubmit: event => {
        event.preventDefault()
        submit()
      },
    },
    h(Tabs, { key: activationMode, activationMode, default: 'first', onChange },
      h(Tabs.Tab, { name: 'first', label: 'First', children: 'One' }),
      h(Tabs.Tab, { name: 'second', label: 'Second', children: 'Two' }),
    ),
    h('button', { type: 'submit' }, 'Save')),
  ))
  const press = async key => {
    let defaultPrevented = false
    await act(async () => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
      document.activeElement?.dispatchEvent(event)
      defaultPrevented = event.defaultPrevented
    })
    return defaultPrevented
  }
  const tabs = () => host.querySelectorAll('[role="tab"]')

  try {
    await render('manual', manualChange)
    let [first, second] = tabs()
    first.focus()
    await press('ArrowRight')
    expect(document.activeElement).toBe(second)
    expect(first.getAttribute('aria-selected')).toBe('true')
    expect(manualChange).not.toHaveBeenCalled()

    expect(await press('ArrowDown')).toBe(false)
    expect(document.activeElement).toBe(second)
    expect(second.getAttribute('aria-selected')).toBe('false')

    if (!await press('Enter')) await act(async () => second.click())
    expect(second.getAttribute('aria-selected')).toBe('true')
    expect(manualChange).toHaveBeenCalledTimes(1)
    expect(submit).not.toHaveBeenCalled()

    await render('automatic', automaticChange)
    const [automaticFirst, automaticSecond] = tabs()
    automaticFirst.focus()
    await press('ArrowRight')
    expect(document.activeElement).toBe(automaticSecond)
    expect(automaticSecond.getAttribute('aria-selected')).toBe('true')
    expect(automaticChange).toHaveBeenCalledTimes(1)
    expect(submit).not.toHaveBeenCalled()

    await act(async () => automaticFirst.click())
    expect(automaticFirst.getAttribute('aria-selected')).toBe('true')
    expect(automaticChange).toHaveBeenCalledTimes(2)
    expect(submit).not.toHaveBeenCalled()

    await act(async () => host.querySelector('button[type="submit"]').click())
    expect(submit).toHaveBeenCalledTimes(1)
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})
