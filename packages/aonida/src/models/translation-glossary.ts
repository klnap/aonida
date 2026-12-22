import { boolean, Model, text, textarea } from './declarations.js'

/** Opt-in editorial collection. Uses the host application's migrations, grants and locale policies. */
export function translationGlossary() {
  return Model.collection({
    name: 'translationGlossary',
    label: 'Translation glossary',
    labels: { singular: 'Glossary entry', plural: 'Translation glossary' },
    localization: 'field',
    content: { public: false },
    fields: {
      title: text({ label: 'Source term', required: true, trim: true, maxLength: 160 }),
      sourceLocale: text({ label: 'Source locale', required: true, trim: true, maxLength: 64 }),
      context: textarea({ label: 'Meaning and context', maxLength: 1000 }),
      modelScope: text({ label: 'Limit to model ID', trim: true, maxLength: 160 }),
      fieldScope: text({ label: 'Limit to field path', trim: true, maxLength: 512 }),
      caseSensitive: boolean({ label: 'Case sensitive' }),
      doNotTranslate: boolean({ label: 'Do not translate' }),
      preferred: text({ label: 'Preferred term', localized: true, trim: true, maxLength: 160 }),
      alternatives: textarea({ label: 'Accepted alternatives, one per line', localized: true, maxLength: 1600 }),
      discouraged: textarea({ label: 'Discouraged terms, one per line', localized: true, maxLength: 1600 }),
      notes: textarea({ label: 'Usage notes', localized: true, maxLength: 1000 }),
    },
  })
}
