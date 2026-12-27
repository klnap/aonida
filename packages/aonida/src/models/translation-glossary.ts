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
      title: text({ label: 'Source term', required: true, trim: true, maxLength: 160 }),
      sourceLocale: text({ label: 'Source locale', required: true, trim: true, maxLength: 64 }),
      context: textarea({ required: false, label: 'Meaning and context', maxLength: 1000 }),
      modelScope: text({ required: false, label: 'Limit to model ID', trim: true, maxLength: 160 }),
      fieldScope: text({ required: false, label: 'Limit to field path', trim: true, maxLength: 512 }),
      caseSensitive: boolean({ required: false, label: 'Case sensitive' }),
      doNotTranslate: boolean({ required: false, label: 'Do not translate' }),
      preferred: text({ required: false, label: 'Preferred term', localized: true, trim: true, maxLength: 160 }),
      alternatives: textarea({ required: false, label: 'Accepted alternatives, one per line', localized: true, maxLength: 1600 }),
      discouraged: textarea({ required: false, label: 'Discouraged terms, one per line', localized: true, maxLength: 1600 }),
      notes: textarea({ required: false, label: 'Usage notes', localized: true, maxLength: 1000 }),
    },
  })
}
