import { createElement as element } from 'react'
import { renderToStaticMarkup as render } from 'react-dom/server'
import { expect, test } from 'vite-plus/test'
import { Avatar, AvatarGroup, AvatarGroupCount, Badge, Button, ColorPicker, Container, Dialog, Drawer, FocusModal } from '../../ui.js'
import { PencilSquare, Plus, Trash } from '../../icons.js'

test('profile images retain initials until loaded without leaking image props onto the root', () => {
  const html = render(element(AvatarGroup, null,
    element(Avatar, { src: '/photo', alt: 'Ada', fallback: 'AD', size: 'xsmall' }),
    element(AvatarGroupCount, null, '+2')))
  expect(html).toContain('data-size="sm"')
  expect(html).toContain('>AD<')
  expect(html).toContain('>+2<')
  expect(html).not.toMatch(/<span[^>]* (src|alt)=/)
})

test('the public design system composes semantic controls and Medusa icons', () => {
  for (const component of [ColorPicker, Dialog, Drawer, FocusModal]) expect(component).toBeDefined()
  const html = render(element(Container, null, element(Badge, null, 'Draft'),
    element(Button, { disabled: true }, element(Plus), 'Create'), element(PencilSquare), element(Trash)))
  expect(html.match(/<svg/g)).toHaveLength(3)
  expect(html).toContain('disabled=""')
  expect(html).toContain('shadow-buttons-inverted')
})
