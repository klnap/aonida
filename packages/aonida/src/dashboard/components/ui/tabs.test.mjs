import { expect, test } from 'vite-plus/test'
import { createElement as h } from 'react'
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
