# SDK, CLI, and MCP

## Content SDK

Install `@aonida/sdk` independently for a frontend or other Content API consumer. Generate schema types in the application project with `bun run aonida types:generate content.generated.ts`, then use them with the SDK:

```ts
import { createClient } from '@aonida/sdk'
import type { ContentSchema } from './content.generated.js'

const client = createClient<ContentSchema>({
  url: process.env.AONIDA_CONTENT_URL!,
  locale: 'en',
})
const articles = await client.find({ collection: 'articles', select: { title: true } })
```

The SDK maps the public Content API contract and does not require server Runtime or PostgreSQL.

## CLI

Use the project-local executable with `bun run aonida ...`. Supported commands are shown by `bun run aonida --help`. Migration and type-generation commands use the configured application. Management commands connect to a running application and require their configured authorization.

## MCP

Local MCP is an opt-in interface to the local Management API. Remote MCP is separately configured and uses approved OAuth grants. Both retain the Management API authorization boundary; neither exposes database access or arbitrary filesystem and shell tools.
