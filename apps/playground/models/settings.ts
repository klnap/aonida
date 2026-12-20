import { Model } from 'aonida'
import { text } from 'aonida/fields'

export const Settings = Model.singleton({
  name: 'site-settings',
  content: { public: true },
  lifecycle: { drafts: true, revisions: true },
  localization: 'none',
  fields: {
    siteName: text({ required: true, content: { public: true } }),
    // Application-owned website exposure: comma-separated locale codes the website serves, for example "pl,en".
    // Registered CMS locales are not public until listed here. Empty means the website falls back to its deployment default.
    websiteLocales: text({ content: { public: true } }),
    defaultWebsiteLocale: text({ content: { public: true } }),
  },
})
