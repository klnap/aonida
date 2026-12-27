# Native field inventory

See [encryption and data protection](encryption.md) for protected field, index, cache and migration rules.

This snapshot covers the 99 named exports of `aonida/fields`. The table lists type-specific registry keys in addition to shared declarations. It describes compiler and query eligibility. It does not certify individual Dashboard editors or end-to-end coverage. See [model examples](models-modules-providers.md).

All 99 runtime exports are distinct factories. The original 62 declarations gained one native measurement declaration, two quantity and dimension helpers, five calendar presets, five media presets, two interactive media presets, one GeoJSON preset and 21 business presets. No utility, alias or type-only export contributes to this count. Conversion helpers live in `aonida/units` and schedule evaluation in `aonida`. The inventory test compares each row with the runtime namespace.

Top-level storage assumes ordinary persisted fields. A group flattens child paths into columns. Arrays and blocks store a single JSONB value and require uniform localization inside that value. Shared and localized columns live on separate tables. Draft and revision snapshots carry logical values including stable row IDs. Computed results are read-time only.

Public filtering and sorting require explicit Content access on the model and field. A listed capability still requires the corresponding operation permission. Group and array filters are structural. A reference requires a public target. Search lists potential indexed text or administrative search sources from the Content search compiler. Field visibility, configured paths and permissions still apply.

## Capability matrix

**S** means supported. **R** means supported with restrictions. **D** means unsupported by design. **N** means not applicable. **M** identifies a missing dedicated control. **U** means unverified. A dash in Search means no native source. The restrictions below apply to every row.

- **Validation** covers direct Zod and asynchronous candidate validation on native inputs. Presets can own their schema and restrict custom options. Use model validation for cross-field rules. The logical type column describes logical storage, not a Zod transformation result. Dates, exact decimals and large integers cross the wire as strings. JSON presets use the structured values in the linked examples.
- **Defaults and conditions** run at the model boundary. Defaults apply on creation, including explicit sibling dependencies where supported. Required, read-only and visibility rules have different effects. Only server validation and permissions govern a write. Hiding a control preserves its value. Immutable assignments prevent later changes. Derived results are read-only. Presets expose only the options of their own factory.
- **Index and uniqueness** refer to independent PostgreSQL columns. An index can be declared on eligible group children. Use the model index list for composite uniqueness within one localization scope. The locale is part of each localized key. Use array `uniqueBy` for repeated row values. A measurement index compares canonical quantities. A unique field does not need a duplicate ordinary index. A model index can address a stored scalar even when its preset has no direct index option.
- **Batch** lists eligible collection operations, subject to tracking, uniqueness, field name, locale, write permission and document state. Text can also support replacement. **Editor** reports interactive evidence for specialized controls. M still permits the underlying JSON editor. Other table cells and per-helper bulk workflows remain unverified unless covered by a specific example. Collection columns exclude sensitive fields.
- **Transfer, revisions and publication** use the underlying document shape and stable row IDs. Only writable, non-sensitive properties are import candidates. Reference fields require an accessible target. Untracked data is omitted from inspection. Publication revalidates the effective document. Group children can split by locale but repeated structures share their enclosing scope.
- **Public serialization** requires explicit access. Public filter and sort eligibility below does not grant projection. Local API measurement filters and output units are separate. Dimensions use per-axis Local API predicates, quantity uses child fields and partial dates compare lexically. Omitted precision is never filled for comparison. A sensitive field cannot be public. The three fixed sensitive presets have no opt-out.
- **Extensibility** follows the registered native storage type. Wrap a helper for reusable configuration or register a module field and renderer. A custom type does not inherit reference traversal or search permission by name.

| Helper | Logical type | PostgreSQL | Specific keys | Public filter / sort | Search | Validation | Defaults | Sensitive | Index | Batch | Editor | Transfer |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `measurement` | json | jsonb + numeric(180,0) | unit, units, min, max, precision | no / no | — | S | R | R | R | D | S | R |
| `dimensions` | group | measurement columns per axis | unit, units, axes, precision | no / no | — | R | D | D | children | D | R | R |
| `quantity` | group | numeric + text | units, defaultUnit, min, max | no / no | — | R | D | D | children | D | R | R |
| `partialDate` | text | text | precision, approximate, uncertain, intervals | no / no | text | R | D | D | R | set | U | R |
| `year` | text | text | year only | no / no | text | R | D | D | R | set | U | R |
| `month` | text | text | year and month | no / no | text | R | D | D | R | set | U | R |
| `schedule` | json | jsonb | timezone, exceptions, multipleIntervals | no / no | — | R | D | D | D | D | M | R |
| `recurrence` | json | jsonb | frequencies, exceptions | no / no | — | R | D | D | D | D | M | R |
| `identifier` | string | text | from, previousName | yes / yes | admin | S | U | D | R | D | U | R |
| `primitiveList` | json | jsonb | itemType, minItems, maxItems, uniqueItems | no / no | — | S | R | R | D | D | U | R |
| `dictionary` | json | jsonb | valueType | no / no | — | S | R | R | D | D | U | R |
| `slug` | string | text | source, minLength, maxLength | no / no | admin | S | R | R | R | D | U | R |
| `union` | json | jsonb | variants | no / no | — | S | R | R | D | D | U | R |
| `computed` | resultType | derived | resultType, expression, precision, scale, roundingMode | no / no | — | N | N | D | D | D | N | D |
| `generated` | resultType | result column | resultType, expression, precision, scale, roundingMode | no / no | — | N | N | D | R | D | N | D |
| `externalReference` | string | text | allowedHosts | no / no | — | S | R | R | R | D | U | R |
| `userReference` | string | text | — | no / no | — | S | R | D | D | D | U | R |
| `integer` | number | double precision | min, max, step | no / no | admin | S | R | R | R | D | U | R |
| `text` | string | text | trim, case, unicode, normalize, minLength, maxLength | yes / yes | text | S | R | R | R | set | U | R |
| `textarea` | string | text | trim, case, unicode, normalize, minLength, maxLength, minRows, maxRows | yes / yes | text | S | R | R | R | replace | U | R |
| `richText` | richText | jsonb | editor, minLength, maxLength, minWords, maxWords, allowedNodes, allowedMarks, headingLevels, linkProtocols | no / no | text | S | R | D | D | replace | R | R |
| `reference` | ID or polymorphic | text, pairs or jsonb | target argument, many, inverse, assignment, filter, fields (association rows), minItems and maxItems (rows) | yes / no | — | S | U | D | U | D | R | R |
| `media` | json | jsonb | to, many, usage (single only) | no / no | — | S | R | D | D | D | R | R |
| `image` | assetUsage | jsonb | accept, maxSize, minWidth, maxWidth, minHeight, maxHeight, aspectRatio, crop, focalPoint, requireAlt | no / no | — | R | D | D | D | D | R | R |
| `video` | assetUsage | jsonb | image options, minDuration, maxDuration | no / no | — | R | D | D | D | D | R | R |
| `audio` | assetUsage | jsonb | accept, maxSize, minDuration, maxDuration | no / no | — | R | D | D | D | D | R | R |
| `file` | assetUsage | jsonb | accept, maxSize | no / no | — | R | D | D | D | D | R | R |
| `gallery` | array | jsonb | min, max, to | no / no | — | R | D | D | D | D | R | R |
| `embed` | json | jsonb | providers | no / no | — | R | D | D | D | D | M | R |
| `imageMap` | group | source usage + marker array | to, shapes, fields | no / no | — | R | D | D | children | D | R | R |
| `group` | group | child columns | fields | yes / no | — | S | R | D | children | D | R | R |
| `array` | array | jsonb | fields, minRows, maxRows, uniqueBy | yes / no | — | S | D | D | D | D | R | R |
| `blocks` | blocks | jsonb | blocks, minRows, maxRows | no / no | — | S | D | D | D | D | R | R |
| `email` | string | text | minLength, maxLength | no / no | admin | S | R | R | R | replace | U | R |
| `telephone` | string | text | minLength, maxLength, countries, types, defaultCountry, extension | no / no | — | S | R | R | R | replace | S | R |
| `url` | string | text | minLength, maxLength | no / no | admin | S | R | R | R | replace | U | R |
| `color` | string | text | alpha, palette | no / no | — | S | R | R | R | D | U | R |
| `icon` | string | text | — | no / no | — | S | R | R | R | D | U | R |
| `code` | string | text | language | no / no | — | S | R | R | R | D | U | R |
| `markdown` | string | text | — | no / no | — | S | R | R | R | replace | U | R |
| `number` | number | double precision | min, max, step, precision | yes / yes | admin | S | R | R | R | set | U | R |
| `percentage` | number | double precision | min, max, step, precision | no / no | — | S | R | R | R | D | U | R |
| `slider` | number | double precision | min, max, step | no / no | — | S | R | R | R | D | U | R |
| `rating` | number | double precision | max | no / no | — | S | R | R | R | D | U | R |
| `boolean` | boolean | boolean | — | yes / yes | — | S | R | R | R | set | U | R |
| `select` | string | text | options (list or callback), optionsFrom, dependsOn | yes / yes | admin | S | R | R | R | set | S | R |
| `radioGroup` | string | text | options (list or callback), optionsFrom, dependsOn | no / no | — | S | R | R | R | D | U | R |
| `segmentedControl` | string | text | options (list or callback), optionsFrom, dependsOn | no / no | — | S | R | R | R | D | U | R |
| `buttonGroup` | string | text | options (list or callback), optionsFrom, dependsOn | no / no | — | S | R | R | R | D | U | R |
| `cardSelect` | string | text | options (list or callback), optionsFrom, dependsOn | no / no | — | S | R | R | R | D | U | R |
| `multiSelect` | json | jsonb | options (list or callback), optionsFrom, dependsOn, minSelections, maxSelections | no / no | — | S | R | R | D | D | U | R |
| `checkboxGroup` | json | jsonb | options (list or callback), optionsFrom, dependsOn, minSelections, maxSelections | no / no | — | S | R | R | D | D | U | R |
| `alignment` | string | text | — | no / no | — | S | R | R | R | D | U | R |
| `tags` | json | jsonb | minItems, maxItems | no / no | — | S | R | R | D | D | U | R |
| `country` | string | text | — | no / no | — | S | R | R | R | D | U | R |
| `language` | string | text | — | no / no | — | S | R | R | R | D | U | R |
| `locale` | string | text | — | no / no | — | S | R | R | R | D | U | R |
| `currency` | string | text | — | no / no | — | S | R | R | R | D | U | R |
| `timezone` | string | text | — | no / no | — | S | R | R | R | D | U | R |
| `time` | string | text | — | no / no | — | S | R | R | R | D | U | R |
| `duration` | number | double precision | min, max, unit | no / no | — | S | R | R | R | D | U | R |
| `dateRange` | json | jsonb | — | no / no | — | S | R | R | D | D | U | R |
| `dateTimeRange` | json | jsonb | — | no / no | — | S | R | R | D | D | U | R |
| `timeRange` | json | jsonb | — | no / no | — | S | R | R | D | D | U | R |
| `geolocation` | json | jsonb | — | no / no | — | S | R | R | D | D | U | R |
| `geoJSON` | json | jsonb | geometry, maxBytes, maxPositions | no / no | — | R | D | D | D | D | M | R |
| `address` | json | jsonb | — | no / no | — | S | R | R | D | D | U | R |
| `bigInteger` | bigInteger | numeric | precision, minValue, maxValue | yes / yes | admin | S | R | R | R | D | U | R |
| `decimal` | decimal | numeric | precision, scale, roundingMode, minValue, maxValue | yes / yes | admin | S | R | R | R | D | U | R |
| `money` | json | jsonb | precision, scale, roundingMode, currencies | no / no | — | S | R | R | D | D | U | R |
| `numberRange` | json | jsonb | min, max | no / no | — | S | R | R | D | D | U | R |
| `decimalRange` | json | jsonb | precision, scale, roundingMode, minValue, maxValue | no / no | — | S | R | R | D | D | U | R |
| `date` | date | date | — | yes / yes | admin | S | R | R | R | set | U | R |
| `datetime` | datetime | timestamp | — | yes / yes | admin | S | R | R | R | set | U | R |
| `link` | string or group | text or group columns | types, models, label, target, rel | no / no | — | S | U | D | U | D | U | R |
| `json` | json | jsonb | — | no / no | — | S | R | R | D | D | U | R |
| `mediaFraming` | json | jsonb | — | no / no | — | S | R | R | D | D | U | R |
| `table` | json | jsonb | columns, maxColumns, maxRows, allowedColumnTypes | no / no | — | S | R | D | D | D | R | R |
| `barcode` | string | text | preset | no / no | text | R | D | R | R | set | U | R |
| `qrCode` | string | text | preset | no / no | text | R | D | R | R | set | U | R |
| `iban` | string | text | preset | no / no | — | R | D | fixed | R | D | U | D |
| `bic` | string | text | preset | no / no | text | R | D | R | R | set | U | R |
| `taxId` | string | text | country | no / no | — | R | D | fixed | R | D | U | D |
| `postalCode` | string | text | country | no / no | text | R | D | R | R | set | U | R |
| `isbn` | string | text | preset | no / no | text | R | D | R | R | set | U | R |
| `issn` | string | text | preset | no / no | text | R | D | R | R | set | U | R |
| `orcid` | string | text | preset | no / no | text | R | D | R | R | set | U | R |
| `doi` | string | text | preset | no / no | text | R | D | R | R | set | U | R |
| `ipAddress` | string | text | preset | no / no | text | R | D | R | R | set | U | R |
| `domain` | string | text | preset | no / no | text | R | D | R | R | set | U | R |
| `hostname` | string | text | preset | no / no | text | R | D | R | R | set | U | R |
| `uuid` | string | text | preset | no / no | text | R | D | R | R | set | U | R |
| `semver` | string | text | preset | no / no | text | R | D | R | R | set | U | R |
| `cron` | string | text | preset | no / no | text | R | D | R | R | set | U | R |
| `mimeType` | string | text | preset | no / no | text | R | D | R | R | set | U | R |
| `gradient` | json | jsonb | preset | no / no | — | R | D | R | D | D | U | R |
| `colorPalette` | json | jsonb | preset | no / no | — | R | D | R | D | D | U | R |
| `socialLink` | string | text | hosts | no / no | text | R | D | R | U | set | U | R |
| `signature` | json | jsonb | preset | no / no | — | R | D | fixed | D | D | U | D |

## Sensitive fields

### Example Usage

Keep an internal customer reference available to authorized document readers while excluding it from standard content transfer and revision inspection.

```ts
import { Model } from 'aonida'
import { text } from 'aonida/fields'

export const customer = Model({
  name: 'customer',
  schema: {
    name: text({ required: true }),
    internalReference: text({ required: false, sensitive: true }),
  },
})
```

Use a private root leaf. Nested declarations, relationships, user references, links, rich text, structural containers, literal defaults, public projection and explicit change tracking are rejected at initialization. Sensitive fields cannot supply declarative conditions, computed dependencies or dependent defaults. Filtering, sorting and transfer by these fields are unavailable. Required predicates and contextual choice providers receive a document without sensitive keys. Trusted validation code can inspect the effective document. Candidate validation suppresses advisory messages for the entire model because callbacks can read sibling values.

Without encryption, storage remains plaintext. Combine `sensitive: true` and `encrypted: true` to protect stored bytes as well. Sensitive values remain unavailable for search and ordinary revision inspection. Never include these values in logs or callback errors. Configure read and write permissions separately. Restrict application callbacks and logs accordingly. Changing this flag does not erase historical exports or database snapshots.

## Reading the field contracts

The matrix above describes the individual builders. These rules apply across its rows unless a preset restricts an option. A builder's logical type controls storage and validation. Presentation alone never changes a value into a different database type.

| Family | Write and read values | Storage and projection |
| --- | --- | --- |
| Text, identity, codes, URLs, date and time | Strings in the declared format. The server validates allowed formats and normalizes configured text on submission. Managed identifiers use their own generator | Text or the listed PostgreSQL temporal type. Serialized values are strings |
| Numeric scalars and controls | Finite numbers within field and precision limits. Booleans remain booleans. Zero and false are values | Native numeric and boolean columns. Exact decimals and big integers use strings at JSON boundaries |
| Choices | A literal from static options or a string resolved against allowed dynamic options. Multi-value controls take lists | Stored values identify choices. Display labels are presentation metadata |
| Groups and presets with children | Object with the declared keys. Each child retains its own validation path | Flattened root columns where possible. Localization and indexing follow supported child paths |
| Arrays, blocks, dictionaries, JSON, tables and rich text | Structured values, with row identifiers or discriminators where specified. Validators report the affected path and repeated item | JSONB for composite values. Review historic row identifiers, type names, block discriminators and any embedded references during migrations |
| References and Media | Target identifiers, ordered identifiers, typed target records or usage records according to the builder. Metadata associations carry target and metadata | Native references use source and target identities and field paths. Expansion can omit protected values. Media keeps its usage and framing metadata |
| Computed and generated | Excluded from ordinary writes. Read shape follows the expression and declared output | Review generated expressions and backfill needs on schema changes. Computed and stored values have different indexing rules |

A supplied null, missing key, empty string and empty list are distinct inputs. Required fields reject missing values at complete validation. Publication also checks meaningful text and required relationships. Drafts can defer completeness. The [Model Engine guide](model-engine.md) covers nullable rules, omission and defaults. Projected reads can omit private fields. Detail visibility, sorting, filters, uniqueness and read permission are independent decisions. A table or array child cannot be indexed as if it were a standalone scalar column. Review history, tracking rules and backfills whenever changing a field's physical type, localization, constraints or ownership.
