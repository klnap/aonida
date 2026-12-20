# Structured Tables

`table()` is a native JSON-backed field for tabular document data. It supports a developer-owned fixed schema and an editor-owned schema through the same Dashboard editor.

Register each declaration by key in the model’s `fields` object, for example `fields: { sizeChart, specifications }`.

## Fixed columns

Provide `columns` to define a fixed schema. Column definitions use supported scalar field types, and the column `name` is its stable cell key. Editors can change row order and values but cannot change the columns.

```ts
import { table } from 'aonida/fields'

const sizeChart = table({
  localized: true,
  columns: [
    { name: 'size', type: 'text', label: 'Size', required: true },
    { name: 'width', type: 'number', label: 'Width (cm)', min: 0 },
    { name: 'length', type: 'number', label: 'Length (cm)', min: 0 },
  ],
})
```

Fixed values are `{ rows: [{ id, cells }] }`. `cells` is keyed by the fixed column names. Native scalar `defaultValue` is applied to missing fixed cells when the existing document lifecycle applies defaults and when an editor adds a row. Localized document creation follows the existing localization lifecycle and does not apply localized field defaults. Changing a default affects newly initialized cells only. A field definition change follows the normal model migration lifecycle.

Treat each fixed column `name` as a stable identifier; changing its label or order is safe. Adding optional columns is safe. Removing or renaming a column, changing its native type, tightening constraints, or making it required can make existing values invalid or unreachable. Aonida does not infer a table migration from these schema edits. Use the application's ordinary developer-owned migration to transform persisted JSONB before deploying the new schema, while leaving historical revision snapshots unchanged. Do not use a label edit as a rename signal.

## Editor-defined columns

Omit `columns` to let editors manage the schema. Dynamic columns are part of the document value and are validated on every write.

```ts
const specifications = table({
  localized: true,
  maxRows: 100,
  maxColumns: 12,
  allowedColumnTypes: ['text', 'number', 'checkbox', 'select'],
})
```

The stored and public value is `{ columns: [{ id, label, type, ...constraints }], rows: [{ id, cells }] }`. Cell keys use the stable column ID, not its editable label. Column type changes keep the ID and are blocked in the editor when existing non-empty values do not fit. Removing a column requires confirmation because it removes that column's current cells. Revisions retain earlier schemas and values. Dynamic column defaults are not supported.

## Supported column types and limits

Supported types are `text`, `textarea`, `number`, `checkbox`, `select`, `date`, `datetime`, and `link`. They preserve string, number, boolean, select value, date, and ISO date-time semantics. Select columns require unique options. `number` supports `min`/`max`; text types support `minLength`/`maxLength`; every column may be required.

The defaults are 100 columns and 1,000 rows per field. Developer limits can lower these; the hard configuration bounds are 100 columns and 2,000 rows. A table can contain at most 10,000 cells and each serialized value is limited to 2 MB. Unsupported column types, relationships, media, and Rich Text columns are rejected. Tables can be composed in supported groups, arrays, and blocks when the container's localization and storage shape is supported by the selected database adapter. For PostgreSQL, nested table values persist as JSONB inside the containing group, array item, or block; mixed-localization array/block shapes remain unsupported.

## Localization and lifecycle

The table follows its containing field's localization setting. A nonlocalized table is shared by the document's locales; a localized table stores its entire value, including dynamic column definitions, in each locale. Fixed child definitions inherit the table field's scope. Mixed shared/localized columns inside one table are not supported. This works with document localization, field localization, runtime locale registration, and the existing All Locales workspace.

Cell and schema changes are normal document form changes and use the existing save queue, concurrency checks, revisions, restore validation, draft/published lifecycle, and cache invalidation. Nested tables follow the containing document scope and lifecycle; their rows and dynamic columns do not have independent persistence. The server validates all values, identities, type configuration, constraints, and payload size. DataGrid selection, focus, scroll state, and clipboard selection are presentation state only.

## Content API, SDK, and rendering

Select a table as a complete field (`select: { specifications: true }`). Both public value shapes include columns and rows; fixed columns come from the developer schema, while dynamic columns come from the validated document value. Table-cell filtering, sorting, searching, and nested projection are not supported.

TypeGen keeps fixed cell values typed by their declared columns. Dynamic columns are returned as runtime `DynamicTableValue` data because their schema is editor-owned. The independent SDK package has no Dashboard dependency.

Read-only React consumers can import the isolated renderer from `aonida/ui/table`:

```tsx
<StructuredTable data={product.specifications} />
<StructuredTable data={product.sizeChart} />
```

The renderer emits semantic HTML table markup and accepts ordinary table attributes for consumer styling.

`table()` is exported by `aonida` and can be used in application or module-provided model fields. It does not depend on Attributes, collection ranking, or Rich Text table content.
