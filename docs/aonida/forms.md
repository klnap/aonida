# Dashboard forms

## Example Usage

Use `Form` from `aonida/dashboard` inside the Dashboard. Supply a model to create a document and add its ID to edit. Inside an existing editor omit both props to inherit its form. The generated editor owns authorization, validation, autosave, conflict handling and editing leases.

```tsx
import { Form, Tabs } from 'aonida/dashboard'

export function ArticleForm({ id }: { id: string }) {
  return <Form model="article" id={id}>
    <Form.Main>
      <Tabs>
        <Tabs.Item label="Content">
          <Form.Section title="Article">
            <Form.Field name="title" />
            <Form.Field name="content" />
          </Form.Section>
        </Tabs.Item>
        <Tabs.Item label="Settings"><Form.Field name="slug" /></Tabs.Item>
      </Tabs>
    </Form.Main>
    <Form.Aside><Form.Field name="author" /></Form.Aside>
    <Form.Footer><Form.Submit /></Form.Footer>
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

## Field editing leases

The Dashboard acquires a field lease when an editor changes a value. Moving focus through a field, its toolbar, a picker or a menu does not reserve the field. Autosaves keep the lease so continued typing stays authorized. A manual save releases the leases for the completed save.

Lease renewal ends after two minutes without a new edit. Autosave acknowledgements and background renewals do not extend that window. A hidden tab stops renewal. When the editor resumes after inactivity or tab suspension, the Dashboard confirms ownership and checks the current document version before writing. If access was lost or the document changed, local edits stay available for comparison, deliberate reacquisition and retry, or discard. Manual-save forms never save or discard those edits automatically.
