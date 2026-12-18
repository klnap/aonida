# Aonida Content SDK

Use `createClient` from `@aonida/sdk` for read-only Content API queries. Supply the server origin as `url`. Keep secret credentials out of browser code. Use the public contracts subpath `@aonida/sdk/contracts` for shared types.

In the application workspace run `bun run aonida types:generate content.generated.ts` after changing public model or field exposure. Share the generated `ContentSchema` type with the frontend and type-check `createClient<ContentSchema>` queries. Check selection, filter and sort grants separately. Omit locale for unlocalized models. Collection responses expose `items`.

The application framework includes examples in `dist/docs/interfaces.md`. This client runs independently.
