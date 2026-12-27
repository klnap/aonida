# Dashboard forms

## Example Usage

Use `Form` from `aonida/dashboard` inside the Dashboard. Supply a model to create a document and add its ID to edit. Inside an existing editor omit both props to inherit its form. The generated editor owns authorization, validation, autosave, conflict handling and editing leases.

```tsx
import { Form, Page, Tabs } from 'aonida/dashboard'

export function ArticleForm({ id }: { id: string }) {
  return <Form model="article" id={id}>
    <Page>
      <Page.Main>
        <Tabs>
          <Tabs.Item label="Content">
            <Form.Section title="Article">
              <Form.Field name="title" />
              <Form.Field name="content" />
            </Form.Section>
          </Tabs.Item>
          <Tabs.Item label="Settings"><Form.Field name="slug" /></Tabs.Item>
        </Tabs>
      </Page.Main>
      <Page.Aside><Form.Field name="author" /></Page.Aside>
      <Form.Footer><Form.Submit /></Form.Footer>
    </Page>
  </Form>
}
```

`Form.Section`, `Form.Row`, `Form.Header` and `Form.Collapsible` arrange controls. `Form.Group name="address"` scopes child field names to the address object. `Form.Array name="links"` uses the compiled array editor. `Form.Fields` renders the default layout or an explicit list of names. A field's `render` callback receives `renderDefault()`. Return it alongside your own components to retain the built-in editor. An explicit type parameter on Form binds the render callback's Field names.

The same editor accepts a declarative layout.

```tsx
<Form model="article" composer={{
  main: [{ tabs: [{ label: 'Content', fields: ['title', 'content'] }] }],
  aside: ['author'],
}} />
```

For a generated Management mutation, supply the descriptor and initial values. For example, a lending module can expose a mutation with a text reason and require an expected version.

```tsx
<Form operation={loans.extend} defaultValues={{ id: loan.id, expectedVersion: loan.version }}>
  <Form.Field name="reason" />
  <Form.Submit>Extend loan</Form.Submit>
</Form>
```

Generated operation controls support string, number and boolean editor hints. Complex inputs require custom controls. The Management endpoint validates submissions. Mutation errors appear in the form. Use `Form.Errors` for an explicit summary in model layouts and `Form.Reset` to restore form defaults.

## Shared field rules

A document editor uses one TanStack Form instance across the page, including tabs and the aside. The title subscribes to the field named by `useAsTitle`. Field validators receive native Zod schemas and use Standard Schema in TanStack Form. Blur reveals errors. Subsequent edits revalidate the field.

Export the field map as `schema` in `models/articles.ts`. Import the default export of `./articles.rules.js` as `rules` in that model and pass `schema: withRules(schema, rules)` to `Model`. The two stages give callbacks the document type before TypeScript infers their results.

The Dashboard build discovers `models/<model-id>.rules.ts` or `src/models/<model-id>.rules.ts` for registered models. The Playground uses this module for articles.

```ts
import type { FieldRules } from 'aonida/fields'
import type { schema } from './articles.js'

export default {
  title: { validate: z => z.min(3).max(120) },
  excerpt: {
    validate: z => z.max(500).optional(),
    readOnly: ({ data }) => data.featured === true,
  },
  heading: { compute: ({ data }) => data.title?.toUpperCase() ?? '' },
  eventDate: {
    validate: (z, { data }) => data.type === 'event' ? z : z.optional(),
    hidden: ({ data }) => data.type !== 'event',
  },
} satisfies FieldRules<typeof schema>
```

Target nested declarations with their compiled paths. For example, use `'seo.metaTitle'` for a group, `'links[].label'` for an array or `'layout{hero}.heading'` for an inline block. Each invocation gets the document in `data` and the current field in `value`. A block referenced only by ID has no local declaration from which TypeScript can infer its children.

These files are public. Use type-only imports for the field map. Runtime imports are restricted to Zod and relative `*.shared.ts` helpers. Keep all secrets, services and private logic outside the public graph. Registration requires no Dashboard configuration. Inline server validators run on the backend. A client cannot infer or execute them from HTTP metadata. Treat missing data as normal during editing and when permissions restrict a document.

Use `slug({ computed: { resolve: ({ data }) => data.title, override: true }, unique: true })` for a title-derived address. Manual editing stops automatic changes. Regeneration opts back in before publication. Changing a published slug may break existing links.

Set `lifecycle.drafts.autosave` to `true` for a debounce of 800 ms and maximum wait of 5000 ms, or pass `{ debounce, maxWait }` in milliseconds. Version conflicts require reconciliation. A navigation warning cannot guarantee recovery after the browser closes.
