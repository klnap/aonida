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
      <Page.Header.Title />
      <Page.Header.Actions>
        <Toolbar.Start>Editorial</Toolbar.Start>
        <Toolbar.End>Articles</Toolbar.End>
      </Page.Header.Actions>
    </Page.Header>
    <Page.Content>
      <DataTable columns={['title']} pagination={false} />
    </Page.Content>
    <Page.Footer><Pagination /></Page.Footer>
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
