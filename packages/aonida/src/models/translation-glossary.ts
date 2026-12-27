import { boolean, Model, text, textarea } from './declarations.js'

/** Opt-in editorial collection. Uses the host application's migrations, grants and locale policies. */
export function translationGlossary() {
  return Model({
    name: 'translationGlossary',
    label: 'Translation glossary',
    labels: { singular: 'Glossary entry', plural: 'Translation glossary' },
    localization: 'field',
    content: { public: false },
    schema: {
      title: text({ label: 'Source term', trim: true }).max(160),
      sourceLocale: text({ label: 'Source locale', trim: true }).max(64),
      context: textarea({ label: 'Meaning and context' }).max(1000).optional(),
      modelScope: text({ label: 'Limit to model ID', trim: true }).max(160).optional(),
      fieldScope: text({ label: 'Limit to field path', trim: true }).max(512).optional(),
      caseSensitive: boolean({ default: false, label: 'Case sensitive' }),
      doNotTranslate: boolean({ default: false, label: 'Do not translate' }),
      preferred: text({ label: 'Preferred term', localized: true, trim: true }).max(160).optional(),
      alternatives: textarea({ label: 'Accepted alternatives, one per line', localized: true }).max(1600).optional(),
      discouraged: textarea({ label: 'Discouraged terms, one per line', localized: true }).max(1600).optional(),
      notes: textarea({ label: 'Usage notes', localized: true }).max(1000).optional(),
    },
  })
}
