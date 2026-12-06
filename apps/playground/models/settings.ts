import type { Singleton } from '@klnap/cms'

export const Settings: Singleton = {
  id: 'settings',
  content: { public: true },
  singleton: true,
  publishing: true,
  localization: 'none',
  fields: [{ name: 'siteName', type: 'text', required: true, content: { public: true } }],
}
