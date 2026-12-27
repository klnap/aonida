import { readFileSync } from 'node:fs'
import { Config, Model, Module, Job, Operation, Workflow } from 'aonida'
import { media, reference, text } from 'aonida/fields'
import { localStorage } from 'aonida/storage/local'
import { smtpAdapter } from 'aonida/email/smtp'
import { z } from 'zod'
import { orders } from './orders.module.js'

const asset = Model({ name: 'asset', upload: true, localization: 'none', schema: { alt: text({ required: false }) } })
const author = Model({ name: 'author', localization: 'none', schema: { name: text({ required: false }) } })
const article = Model({
  name: 'article', lifecycle: { drafts: true, revisions: true }, localization: 'field', content: { public: true },
  schema: {
    title: text({ required: true, localized: true, content: { public: true } }),
    author: reference(author.name, { required: false, localized: false }),
    cover: media({ required: false, to: asset.name, localized: true }),
  },
})
const access = { permission: 'documents:write' } as const
const record = Operation.mutation({
  name: 'trial.record', input: z.string(), output: z.string(), workflow: 'transactional', access,
  async run({ input, ctx }) {
    return (await ctx.documents.create({ model: 'author', data: { name: input } })).id
  },
})
const trial = Module({
  name: 'trial', operations: [record],
  workflows: [Workflow({
    name: 'trial.import', version: 1, input: z.string(), access,
    async run({ input, step }) { return step.run('record', record, input) },
  })],
  jobs: [Job({
    name: 'trial.square', input: z.number(),
    async run({ input }) {
      if (input === 77) await new Promise(resolve => setTimeout(resolve, 8000))
      return input * input
    },
  })],
})
const profile = process.env.PROFILE ?? 'C'
export default Config({
  database: { url: process.env.DATABASE_URL! }, models: [article, author, asset],
  ...(profile === 'C' && { encryption: { key: process.env.KEY_FILE ? readFileSync('/keys/receipts', 'utf8').trim() : process.env.AONIDA_BUILD_KEY! } }),
  modules: profile === 'A' ? [] : profile === 'B' ? [trial] : [trial, orders],
  delivery: { outbox: { source: 'https://cms:8443/', targets: [] } },
  authentication: {
    requireEmailCode: true,
    async authorizePasswordRecovery() { return false },
    secret: process.env.KEY_FILE ? readFileSync(process.env.KEY_FILE, 'utf8').trim() : undefined,
  },
  providers: {
    storage: { media: localStorage({ directory: '/media', durable: true }) },
    email: smtpAdapter({ host: 'mail', port: 1025, requireTLS: false, from: 'cms@example.test' }),
  },
})
