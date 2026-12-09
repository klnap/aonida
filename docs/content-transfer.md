# Native content transfer

Content Transfer is an optional native module. Register the module with ID `content-transfer` to expose `runtime.transfer`, Management API operations, and collection toolbar actions. It uses the Local API and Operations Engine for writes and authorized document listing for exports; it never writes storage rows directly.

## Formats and limits

- **JSON** is the versioned canonical format: `{ "format": "aonida-content", "version": 1, "documents": [...] }`. Each entry identifies a model and logical document ID. Unlocalized values use `data`; document-localized models use `locales`; field-localized models use `shared` plus `locales`. Field values remain JSON values, and BigInteger, Decimal, and Money must use their exact native string representation. Null, missing, empty, zero, and false remain distinct. Unsupported versions and incompatible/unknown fields fail closed.
- **CSV** uses a header row and quoted UTF-8 cells. Structured values use JSON-encoded cells. BigInteger and Decimal values are prefixed with the spreadsheet text marker `'` so spreadsheet apps do not round them; this module removes that marker when importing valid exact numeric text. Formula-like text is similarly prefixed for spreadsheet safety, so CSV may carry a leading apostrophe for those values; use canonical JSON when exact arbitrary string round trips are required. A locale column may group rows for the same document; duplicate document/locale pairs are invalid. Empty cells are empty strings; use JSON `null` in a structured cell for explicit null.
- **XLSX** uses the selected worksheet, with structured values encoded as JSON text. Exact numeric and date/time values must be supplied as text to avoid spreadsheet rounding or implicit timezone conversion. Formula cells and macro-enabled workbooks are rejected; formulas are never evaluated. Exported values are text cells, preventing formula injection and numeric precision loss.

Uploads are limited to 16 MiB, 2,000 documents, 32 levels of nested JSON, and 1 MiB per string value. XLSX expanded content and exported output are bounded. Exports are capped at 2,000 logical documents / 10,000 localized rows and 32 MiB. Export pagination is deterministic but is not snapshot-consistent while content changes. Binary asset data is never included.

The Management API admits at most two transfer requests concurrently per API process; additional requests receive `429 TRANSFER_BUSY`. Direct trusted calls to `runtime.transfer` are caller-managed and should use equivalent admission control.

## Native field representation matrix

The matrix is derived from this branch's built-in field registry and Operations Engine validator. “Canonical” means the native JSON value accepted and returned by the Local API; spreadsheet cells use text/JSON encodings where a scalar cell would lose structure or precision.

| Registered native field type(s) | Canonical value | Transfer representation and verified notes |
|---|---|---|
| `text`, `textarea`, `email`, `telephone`, `url`, `slug`, `color`, `icon`, `code`, `markdown`, `link`, `externalReference`, `select`, `radioGroup`, `segmentedControl`, `buttonGroup`, `cardSelect`, `alignment`, `country`, `language`, `locale`, `currency`, `timezone`, `time` | string | JSON string; CSV/XLSX text cell. Native validation still applies. |
| `number`, `integer`, `percentage`, `slider`, `rating`, `duration` | finite number | JSON number; tabular text parses according to native numeric semantics. These are JavaScript numeric fields, unlike exact numeric types. |
| `checkbox` | boolean | JSON boolean; tabular `true`/`false`. |
| `bigInteger`, `decimal` | exact decimal/integer string | JSON string; tabular text. XLSX numeric cells are rejected; CSV export uses a spreadsheet text marker. |
| `date`, `datetime` | ISO date/date-time string | JSON string. Tabular exports use ISO text; XLSX date cells are read as UTC wall-clock dates by the format library. For timezone-sensitive timestamps, supply ISO text with an explicit offset. |
| `money`, `numberRange`, `decimalRange`, `dateRange`, `dateTimeRange`, `timeRange`, `multiSelect`, `checkboxGroup`, `primitiveList`, `tags`, `dictionary`, `geolocation`, `address`, `json`, `mediaFraming` | typed JSON object/array/scalar | Canonical JSON preserves the object/array shape. Tabular fields are JSON-encoded text cells. Money and Decimal range members remain strings and use native normalization (for example configured scale). |
| `group` | nested object | Canonical JSON object. Nested field paths are selectable and mapped; tabular columns use dotted paths. |
| `array` | array of `{ id, ...fields }` | Canonical JSON preserves stable item IDs. Tabular fields use a JSON-encoded cell when selected as a whole. |
| `blocks` | array of `{ id, type, ...fields }` | Canonical JSON preserves block type and instance IDs. Tabular representation is JSON-encoded. |
| `union` | tagged `{ type, value }` object | Canonical JSON preserves tag and primitive value; tabular representation is JSON-encoded. |
| `relationship`, `userReference` | document ID or list of document IDs | Canonical JSON uses native IDs; target access and integrity are rechecked by native operations. Tabular representation is a JSON cell for lists. |
| `polymorphicRelationship` | `{ model, id }` or list of those objects | Canonical JSON preserves explicit model and document identity; target type is validated natively. Tabular representation is JSON-encoded. |
| `assetUsage` | explicit upload model, asset ID and presentation values | Canonical JSON preserves the reference and framing/alt/caption, never binary data. Tabular representation is JSON-encoded. |
| `richText` | canonical ProseMirror JSON | Canonical JSON preserves nodes, marks and stable node IDs. Native validation applies enabled features and normalization; files without stable IDs may receive IDs on native create. Tabular representation is JSON-encoded. |
| `computed`, `generated`, read-only and system-managed fields | read-only/runtime values | Not importable or included in export. Generated values are recomputed by the Operations Engine. |
| custom registered field types | type-specific native JSON value | Uses the existing field validator and custom-field callback. Compatibility depends on that field's serialized contract; custom values have no blanket lossless-round-trip guarantee. |

Structured Tables are not registered native field types in this branch and are therefore not advertised as supported. The focused regression corpus verifies representative built-in scalar, exact-number, temporal, structural, relationship, asset, rich-text, union, JSON, and custom-field values through native validation and canonical export; it is not a persistence integration test for every field configuration.

## Import behavior

The Dashboard workflow is Upload → Mapping → Validation → Confirmation → Import → Results. Column mappings are explicit and deterministic; unmapped columns are ignored, and ambiguous/incompatible mappings are rejected. The optional identity column uses native document identity. Update/upsert can additionally use a selected eligible unique field; matching must be unambiguous. Create never overwrites, update never creates, and upsert requires explicit identity or a unique-field rule. Duplicate input identities fail as individual items.

Omitted update values are retained. An explicitly supplied null clears a nullable value; empty text, empty arrays, zero, and false are preserved. Localized rows with the same ID are grouped as one document. Existing locales are updated and missing locales are created without duplicating the logical document. Only supplied locales are changed. Locale identities must already be registered for the model. Imports create or edit drafts and never publish or delete. Each logical document is atomic; independent failures do not roll back successful documents. A post-commit hook/result failure is reported as an unknown outcome (not as a definite failure), stops later items, and marks them not processed; reconcile that document before retrying. Cancellation is observed between documents and does not undo committed items.

Validation is a preview against the state it observed. Execution revalidates through native operations, so later concurrent changes can still cause an item to fail. Validation does not hold a transaction open until confirmation. Relationships and asset references are revalidated by native document operations during execution; transfer validation does not promise early detection of every target permission or concurrent reference change.

## Field compatibility and authorization

Editable fields represented by native JSON serialization are eligible, including nested groups, arrays, blocks, unions, Rich Text, JSON, relationships, and asset references when their schema shape is supported by the active adapter. Custom fields use the registered native field validator. Generated, computed, read-only, and system-managed fields cannot be imported; generated values are recomputed by native operations. Tabular formats encode complex values as JSON cells rather than flattening them. A field family without an authoritative native representation is rejected instead of claimed as round-trip safe.

Export requires `transfer:export` and native document read access; import requires `transfer:import` and native create/update access. Model and locale checks are repeated for execution, and operations revalidate document and reference invariants. This branch's authorization registry does not yet provide field-level or per-document grants; deployments requiring those finer rules need the AUTH integration to extend the transfer authorization callbacks before enabling the module for those principals. Export scope is resolved server-side, including all pages of filtered results, and selected exports are restricted to the provided IDs.

The intended AUTH connection points are explicit: model/locale authorization is `TransferAuthorization.assertModel`; record checks are `assertDocument`; top-level and nested field projection/writes are `assertFields`; import execution rechecks those callbacks immediately before its native operation. Secret Keys must use their own restricted principal and explicitly hold `transfer:import`/`transfer:export` plus `documents:write`/`documents:read`; they do not inherit issuer authority. There is no persisted artifact ownership in this synchronous implementation; downloads are same-request private responses. An asynchronous Jobs integration must bind artifact ownership and every download/cancel/result request to the initiating principal.

## Background execution and artifacts

This branch has no native Jobs, Notifications, or private temporary-artifact lifecycle. Transfers therefore run synchronously in the Management request and return bounded results directly; cancellation is request-scoped and safe only between committed documents. No transfer artifact is persisted or shared with a worker. Large transfers beyond the documented bounds are rejected rather than queued. A future Jobs integration must preserve the initiating principal, authorize downloads, and avoid retrying uncertain committed imports.

The independently developed PERSPECTIVES workstream should feed its authoritative filtered IDs/query into the existing server-side `where` and `ids` export scope. This module has no dependency on that unintegrated contract. Structured Tables are absent from this branch's field registry; when that field capability lands, it must provide its canonical JSON representation through the existing native field serialization/validation contract before being added to the matrix.

## Management API

The optional Management API exposes inspect, validate, import, and export operations under `/api/admin/management/v1/models/{model}/content-transfer/`. It accepts multipart `file` and JSON `config` fields for imports, and returns the selected format as a private download for exports. See the generated [Management OpenAPI contract](management-openapi.json). Automation clients can call these typed Management operations using their existing Management transport; the public Content API SDK remains a query client and does not expose administrative transfer operations.
