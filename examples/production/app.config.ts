import { readFileSync } from 'node:fs'
import { defineConfig, defineModel, defineModule, defineJob, defineOperation, defineWorkflow, media, reference, text } from 'aonida'
import { localStorage } from 'aonida/storage/local'
import { smtpAdapter } from 'aonida/email/smtp'
import { z } from 'zod'
import { orders } from './orders.module.js'

const asset = defineModel({ name: 'asset', upload: true, localization: 'none', fields: { alt: text() } })
const author = defineModel({ name: 'author', localization: 'none', fields: { name: text() } })
const article = defineModel({
  name: 'article', lifecycle: { drafts: true, revisions: true }, localization: 'field', content: { public: true },
  fields: {
    title: text({ required: true, localized: true, content: { public: true } }),
    author: reference({ to: author.name, localized: false }),
    cover: media({ to: asset.name, localized: true }),
  },
})
const access = { permission: 'documents:write' } as const
const record = defineOperation({
  name: 'trial.record', input: z.string(), output: z.string(), workflow: 'transactional', access,
  async run({ input, ctx }) {
    return (await ctx.documents.create({ model: 'author', data: { name: input } })).id
  },
})
const trial = defineModule({
  name: 'trial', operations: [record],
  workflows: [defineWorkflow({
    name: 'trial.import', version: 1, input: z.string(), access,
    async run({ input, step }) { return step.run('record', record, input) },
  })],
  jobs: [defineJob({
    name: 'trial.square', input: z.number(),
    async run({ input }) {
      if (input === 77) await new Promise(resolve => setTimeout(resolve, 8000))
      return input * input
    },
  })],
})
const profile = process.env.PROFILE ?? 'C'
export default defineConfig({
  database: { url: process.env.DATABASE_URL! }, models: [article, author, asset],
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
