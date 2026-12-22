import { Module, Config, Model, Operation, Job } from 'aonida'
import { text, textarea, richText, json, reference } from 'aonida/fields'
import { z } from 'zod'

const visible = { public: true }
const title = () => text({ required: true, content: visible })
const model = (name, fields, extra = {}) =>
  Model.collection({ name, localization: 'none', content: visible, fields, ...extra })
const ref = (to, many = false) => reference(to, { many, localized: false, content: visible })
const methods = [
  'findById',
  'findOne',
  'count',
  'update',
  'delete',
  'createLocale',
  'publish',
  'unpublish',
  'restoreRevision',
  'findRevisions',
  'getLifecycleMetadata',
]
const operations = methods.map((method) =>
  Operation.mutation({
    name: 'probe.' + method,
    access: { permission: 'documents:read' },
    input: z.record(z.string(), z.unknown()),
    run: ({ input, ctx }) => ctx.documents[method](input),
  }),
)
operations.push(
  Operation.mutation({
    name: 'probe.echo',
    access: { permission: 'documents:read' },
    input: z.number(),
    run: ({ input }) => input,
  }),
)
export default Config({
  database: { url: process.env.DATABASE_URL },
  authentication: { baseURL: 'https://bench.example.test' },
  models: [
    model('product', {
      slug: text({
        required: true,
        unique: true,
        content: { ...visible, sort: true, filter: ['equals'] },
      }),
      title: title(),
      segment: text({ required: true, content: { ...visible, filter: ['equals'] } }),
      description: textarea({ content: visible }),
    }),
    model('variant', { title: title(), product: ref('product') }),
    model('asset', { title: title(), mime: title() }),
    model('author', { title: title(), portrait: ref('asset') }),
    model('category', { title: title() }),
    model(
      'article',
      {
        title: text({ required: true, localized: true, content: visible }),
        story: richText({ localized: true, content: visible }),
        layout: json({ localized: true, content: visible }),
        author: ref('author'),
        categories: ref('category', true),
      },
      { localization: 'field', lifecycle: { drafts: true, revisions: true } },
    ),
  ],
  modules: [
    Module({
      name: 'probe',
      operations,
      jobs: [
        Job({
          name: 'probe.job',
          input: z.object({}),
          async run() {
            return 42
          },
        }),
      ],
    }),
  ],
})
