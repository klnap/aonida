import { Model } from 'aonida'
import { integer, relationship, select, text } from 'aonida/fields'
import Reviewers from './reviewer.js'

export default Model({
  name: 'exhibits',
  localization: true,
  lifecycle: { drafts: true, revisions: true },
  schema: {
    title: text(),
    inventoryNumber: text({ localized: false, unique: true }),
    collection: relationship({ model: 'categories', localized: false, validate: ({ schema }) => schema.refine(id => id.length > 0) }),
    curator: relationship({ model: 'reviewers', localized: false }),
    reviewers: relationship({
      model: Reviewers, multiple: true, localized: false,
      validate: {
        shared: ({ schema }) => schema.min(1).max(5),
        server: ({ schema, resolve }) => schema.superRefine(async (ids, ctx) => {
          const users = await resolve(ids, { select: ['active'] })
          users.forEach((user, index) => {
            if (!user.active) ctx.addIssue({ code: 'custom', path: [index], message: 'Unavailable reviewer.' })
          })
        }),
      },
    }),
    related: relationship({
      model: ['articles', 'categories'], multiple: true,
      validate: ({ schema }) => schema.max(12),
    }).optional(),
    credits: relationship({
      model: 'reviewers', multiple: true, localized: false,
      schema: {
        role: select({ options: ['artist', 'designer', 'maker'] }),
        position: integer().min(0),
      },
      validate: ({ schema }) => schema.max(20).refine(
        rows => new Set(rows.map(row => row.metadata.position)).size === rows.length,
        { error: 'Credit positions must be distinct.' },
      ),
    }).optional(),
  },
  validate: ({ schema }) => schema.refine(data => !data.reviewers.includes(data.curator),
    { error: 'Choose reviewers other than the curator.', path: ['reviewers'] }),
})
