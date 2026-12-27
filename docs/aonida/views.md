# Dashboard resource views

## Example Usage

Use `ListView` for a collection or `DetailView` for one authorized document. Both use the generated Dashboard resource flow.

```tsx
import { ListView, DetailView } from 'aonida/dashboard'

<ListView model="article" pageSize={20} />
<DetailView model="article" id={id} />
```

Wrap a section by calling its supplied renderer. Omit the call to replace that section. The toolbar renderer includes the registered toolbar contributions. Default loading, error and empty states remain in place when another region changes.

```tsx
<ListView model="article" regions={{
  toolbar: ({ renderDefault }) => <div>{renderDefault()}<p>Review drafts first</p></div>,
  empty: () => <p>No articles yet</p>,
}} />
```

Use `Root` to supply the layout. The heading reads the current resource label. The table and pagination share selection, results and query state. Page size changes reset the page to one and request a new server page. Accepted sizes range from 1 to 100. Disable the table's built-in navigation when supplying separate controls.

```tsx
import { DataTable, ListView, Page, Pagination, Toolbar } from 'aonida/dashboard'

<ListView.Root model="article">
  <Page.Root>
    <Page.Header>
      <Page.Heading><Page.Title /><Page.Description>Editorial queue</Page.Description></Page.Heading>
      <Page.Actions><Toolbar.End>Articles</Toolbar.End></Page.Actions>
      <Page.Toolbar><Toolbar.Start>Editorial</Toolbar.Start></Page.Toolbar>
    </Page.Header>
    <Page.Body>
      <Page.Content>
        <DataTable columns={['title']} pagination={false} />
        <Pagination />
      </Page.Content>
    </Page.Body>
  </Page.Root>
</ListView.Root>
```

Compose `Pagination.Previous`, `Pagination.Pages`, `Pagination.Next`, `Pagination.PageSize` and `Pagination.Summary` to choose individual controls. The page number strip shows at most five buttons.

For manual detail layouts, `Form` inherits the active editor. Leave its model and ID unset. The default editor still owns unsaved changes, validation, version checks and editing leases.

```tsx
import { DetailView, Form, Page } from 'aonida/dashboard'

<DetailView.Root model="article" id={id}>
  <Page>
    <Page.Header><Page.Header.Title /></Page.Header>
    <Page.Content>
      <Form>
        <Form.Main><Form.Field name="title" /></Form.Main>
        <Form.Footer><Form.Submit /></Form.Footer>
      </Form>
    </Page.Content>
  </Page>
</DetailView.Root>
```

A render callback on ListView.Root receives the default collection layout. On DetailView.Root it receives the editor fields. A manual detail layout replaces the standard heading and toolbar. Use the default view with a local content override to keep publication controls.

## Page composition

Use `Page.Heading` and `Page.Actions` for the first row and `Page.Toolbar` for the full-width second row. Place `Page.Content` and an optional `Page.Aside` inside `Page.Body`. The aside stacks on narrow screens. Without it, content spans the body. Put pagination directly inside content or in a semantic footer. The former `Page.Footer` helper has been removed.

### Example Usage

```tsx
import { Field, Section } from 'aonida/dashboard'

<Section>
  <Section.Header>
    <div><Section.Title>Attribution</Section.Title><Section.Description>Public credit</Section.Description></div>
    <Section.Actions>{actions}</Section.Actions>
  </Section.Header>
  <Section.Content>
    <Field name="author" invalid={Boolean(error)}>
      <Field.Label>Author</Field.Label>
      <Field.Description>Use the author's display name.</Field.Description>
      <Field.Control required />
      <Field.Error>{error}</Field.Error>
      <Field.Actions>{suggestions}</Field.Actions>
    </Field>
  </Section.Content>
</Section>
```

The label, description and error share the control's accessible relationships. Keep one control per field. For a specialized control use a compatible input from `aonida/ui` inside the same field.
