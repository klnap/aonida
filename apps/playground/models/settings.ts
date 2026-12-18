import type { Model } from 'aonida'

export const Settings: Model = {
  id: 'site-settings',
  content: { public: true },
  singleton: true,
  lifecycle: { drafts: true, revisions: true },
  localization: 'none',
  fields: [
    { name: 'siteName', type: 'text', required: true, content: { public: true } },
    // Application-owned website exposure: comma-separated locale codes the website serves, for example "pl,en".
    // Registered CMS locales are not public until listed here. Empty means the website falls back to its deployment default.
    { name: 'websiteLocales', type: 'text', content: { public: true } },
    { name: 'defaultWebsiteLocale', type: 'text', content: { public: true } },
  ],
}
