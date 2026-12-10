# Application execution and Context

Create a managed application from the consumer configuration. Application owns initialization and the resources it creates; call `close()` during orderly shutdown.

```ts
import { createApplication } from 'aonida'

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

The built-in HTTP server and CLI job worker share Managed Application startup, readiness and shutdown. An admitted Management request carries its verified principal and the IAM decision within one execution scope. The Content API preserves its public projections and credential grants. The job runner opens a fresh scope for each claimed attempt and checks that any recorded user is still active. Shutdown stops admitting work and lets in-flight handlers and batches settle before closing PostgreSQL and authentication resources. Document operations own their transaction scopes. A whole HTTP request or job batch can include independent operations, so it has no implicit outer transaction.
