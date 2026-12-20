import { createRoot } from 'react-dom/client'
import { createElement as h, useState } from 'react'
import { ColorPicker } from '../ui/color-picker.js'
import { initReactI18next } from 'react-i18next'
import i18next from 'i18next'
import { en } from '../../i18n/translations/en.js'

i18next.use(initReactI18next).init({ lng: 'en', resources: { en: { dashboard: en } } })
window.events = []
const callbacks = {
  onCommit: (color) => window.events.push(['commit', color]),
  onChange: (color) => window.events.push(['change', color]),
  onCancel: () => window.events.push(['cancel']),
}
function Fixture() {
  const [value, set] = useState('#123456')
  window.receive = set
  return h(
    'main',
    null,
    h(ColorPicker, { ...callbacks, label: 'Brand', value, presets: [{ name: 'Custom', color: '#abcdef' }] }),
    h(ColorPicker, {
      ...callbacks,
      label: 'Accent',
      defaultValue: '#abcdef',
      defaultColor: '#223344',
      alpha: true,
      presets: [],
    }),
    h(ColorPicker, { label: 'Locked', readOnly: true }),
    h(ColorPicker, { label: 'Disabled', disabled: true }),
    h(ColorPicker, { label: 'Invalid', invalid: true }),
  )
}
createRoot(document.body.appendChild(document.createElement('div'))).render(h(Fixture))
