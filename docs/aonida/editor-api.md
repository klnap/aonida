# Dashboard Editor API

## Use Cases

- An extension disables its save button while the active document is clean or saving.
- A locale-aware action reads the current locale and invokes publication only when the editor reports that it is available.
- A custom field validates the active form values with a Zod 4 schema and displays the returned issue paths.

`useEditor()` exposes the active document editor snapshot. A selector limits React updates to the selected value:

```tsx
const dirty = useEditor(editor => editor.isDirty)
const save = useEditor(editor => editor.save)
```

Inside a document editor extension, import `useEditorTitle` from `aonida/dashboard` and call `const title = useEditorTitle()`. It follows the active language or shared title before autosave. A cleared, missing or restricted title uses the model label. The Article sidebar and copy action use this hook to stay in sync with the heading.

The snapshot contains the document id, model, active locale, status and version, plus save, publication, and revision capability flags. Lifecycle methods are asynchronous and must only be called when their matching `can*` property is true. The Dashboard still enforces the current user's authorization and record capabilities when each operation runs.

`editor.form.store` is the active React Hook Form instance used by the document editor. It remains the only value store. `editor.form.validate(schema)` accepts the Standard Schema interface, including schemas that implement that protocol such as Zod 4. It returns a promise with parsed values or the schema's issues without converting or discarding their paths. A schema transform therefore appears in `values` after successful validation.

TanStack Form also accepts the same Standard Schema directly as a validator. It validates the form's input values, and its submit handler receives those input values. Parse them with the schema in the submit handler when transformed output is needed. The Dashboard Editor API keeps its existing form instance and does not create a second TanStack Form store.

The editor status values are `loading`, `saved`, `dirty`, `saving`, `failed`, and `conflict`. Capability flags account for the current model, workspace, record and authorization state; a method can still reject if permissions or version state change after the snapshot was read. `duplicate()` opens the existing duplicate draft flow and resolves after that flow is opened; creation completes through the normal form submission.

Use the `Editor` component for render prop access in extension UI:

```tsx
<Editor>{editor => <button disabled={!editor.canSave} onClick={() => void editor.save()}>Save</button>}</Editor>
```

Actions that open a confirmation dialog resolve when the flow finishes, including cancellation or blocked impact checks. Re-read the snapshot before assuming a mutation succeeded. Choose a single locale before calling `unpublish()`. Deletion uses the document trash flow with its existing preview and confirmation. Translation deletion remains an explicit separate UI action. Revision restoration flushes pending edits and supplies the expected version.

## Example Usage

```tsx
import { useEditor, type EditorSnapshot } from 'aonida/dashboard'

const selectSaveState = (editor: EditorSnapshot) => ({
  canSave: editor.canSave,
  isSaving: editor.isSaving,
  save: editor.save,
})

function SaveButton() {
  const { canSave, isSaving, save } = useEditor(selectSaveState)

  return <button disabled={!canSave || isSaving} onClick={() => void save()}>Save</button>
}
```
