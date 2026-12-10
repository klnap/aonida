# Application execution and Context

Create a managed application from the consumer configuration. Application owns initialization and the resources it creates; call `close()` during orderly shutdown.

```ts
import { createApplication } from '@aonida/cms'

const app = await createApplication(config)
try {
  const identity = await app.authenticate(request)
  if (identity.status !== 'ok') throw new Error('Authentication required')
  const article = await app.execute(readArticle, { id }, { principal: identity.principal })
} finally {
  await app.close()
}
```

An operation receives `input` and its execution-bound `ctx`. Use `ctx.documents` for document work and `ctx.operations.execute()` for nested business operations. These services retain the current principal, authorization, locale, and transaction participation; callers do not forward those values to each service call.

```ts
const publishArticle = {
  async execute({ input, ctx }) {
    const article = await ctx.documents.findById(articles, input.id)
    return ctx.documents.update(articles, {
      id: article.id,
      data: { featured: true },
    })
  },
}
```

Context-bound services become invalid when execution ends. A participating failure makes the shared transaction rollback-only, even if a caller catches that failure. Admitted nested work is settled before finalization. A PostgreSQL transaction uses one connection; concurrent calls do not imply parallel database execution. Detached work belongs in Jobs or Events and must execute later with a fresh authorized context.
