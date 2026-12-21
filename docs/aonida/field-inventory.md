# Native field inventory

This snapshot covers the 99 named exports of `aonida/fields`. The table lists type-specific registry keys in addition to shared declarations. It describes compiler and query eligibility. It does not certify individual Dashboard editors or end-to-end coverage. See [model examples](models-modules-providers.md).

All 99 runtime exports are distinct factories. The original 62 declarations gained one native measurement declaration, two quantity and dimension helpers, five calendar presets, five media presets, two interactive media presets, one GeoJSON preset and 21 business presets. No utility, alias or type-only export contributes to this count. Conversion helpers live in `aonida/units` and schedule evaluation in `aonida`. The inventory test compares each row with the runtime namespace.

Top-level storage assumes ordinary persisted fields. A group flattens child paths into columns. Arrays and blocks store a single JSONB value and require uniform localization inside that value. Shared and localized columns live on separate tables. Draft and revision snapshots carry logical values including stable row IDs. Computed results are read-time only.

Public filtering and sorting require explicit Content access on the model and field. A listed capability still requires the corresponding operation permission. Group and array filters are structural. A reference requires a public target. Search lists potential indexed text or administrative search sources from the Content search compiler. Field visibility, configured paths and permissions still apply.

| Helper | Logical type | PostgreSQL | Specific keys | Public filter / sort | Search |
| --- | --- | --- | --- | --- | --- |
| `measurement` | json | jsonb + numeric(180,0) | unit, units, min, max, precision | Local API only / Local API only | — |
| `dimensions` | group | measurement columns per axis | unit, units, axes, precision | by axis in Local API | — |
| `quantity` | group | numeric + text | units, defaultUnit, min, max | by child | — |
| `partialDate` | text | text | precision, approximate, uncertain, intervals | text / lexical | admin |
| `year` | text | text | year only | text / lexical | admin |
| `month` | text | text | year and month | text / lexical | admin |
| `schedule` | json | jsonb | timezone, exceptions, multipleIntervals | no / no | — |
| `recurrence` | json | jsonb | frequencies, exceptions | no / no | — |
| `identifier` | string | text | from, previousName | yes / yes | admin |
| `primitiveList` | json | jsonb | itemType, minItems, maxItems, uniqueItems | no / no | — |
| `dictionary` | json | jsonb | valueType | no / no | — |
| `slug` | string | text | source, minLength, maxLength | no / no | admin |
| `union` | json | jsonb | variants | no / no | — |
| `computed` | resultType | derived | resultType, expression, precision, scale, roundingMode | no / no | — |
| `generated` | resultType | result column | resultType, expression, precision, scale, roundingMode | no / no | — |
| `externalReference` | string | text | allowedHosts | no / no | — |
| `userReference` | string | text | — | no / no | — |
| `integer` | number | double precision | min, max, step | no / no | admin |
| `text` | string | text | trim, case, unicode, normalize, minLength, maxLength | yes / yes | text |
| `textarea` | string | text | trim, case, unicode, normalize, minLength, maxLength, minRows, maxRows | yes / yes | text |
| `richText` | richText | jsonb | editor, minLength, maxLength, minWords, maxWords, allowedNodes, allowedMarks, headingLevels, linkProtocols | no / no | text |
| `reference` | ID or polymorphic | text, pairs or jsonb | target argument, many, inverse, assignment, filter, fields (association rows), minItems and maxItems (rows) | yes / no | — |
| `media` | json | jsonb | to, many, usage (single only) | no / no | — |
| `image` | assetUsage | jsonb | accept, maxSize, minWidth, maxWidth, minHeight, maxHeight, aspectRatio, crop, focalPoint, requireAlt | no / no | — |
| `video` | assetUsage | jsonb | image options, minDuration, maxDuration | no / no | — |
| `audio` | assetUsage | jsonb | accept, maxSize, minDuration, maxDuration | no / no | — |
| `file` | assetUsage | jsonb | accept, maxSize | no / no | — |
| `gallery` | array | jsonb | min, max, to | structural / no | — |
| `embed` | json | jsonb | providers | no / no | — |
| `imageMap` | group | source usage + marker array | to, shapes, fields | structural / no | — |
| `group` | group | child columns | fields | yes / no | — |
| `array` | array | jsonb | fields, minRows, maxRows, uniqueBy | yes / no | — |
| `blocks` | blocks | jsonb | blocks, minRows, maxRows | no / no | — |
| `email` | string | text | minLength, maxLength | no / no | admin |
| `telephone` | string | text | minLength, maxLength, countries, defaultCountry, types, extension | no / no | — |
| `url` | string | text | minLength, maxLength | no / no | admin |
| `color` | string | text | alpha, palette | no / no | — |
| `icon` | string | text | — | no / no | — |
| `code` | string | text | language | no / no | — |
| `markdown` | string | text | — | no / no | — |
| `number` | number | double precision | min, max, step, precision | yes / yes | admin |
| `percentage` | number | double precision | min, max, step, precision | no / no | — |
| `slider` | number | double precision | min, max, step | no / no | — |
| `rating` | number | double precision | max | no / no | — |
| `boolean` | boolean | boolean | — | yes / yes | — |
| `select` | string | text | options, optionsFrom, dependsOn | yes / yes | admin |
| `radioGroup` | string | text | options, optionsFrom | no / no | — |
| `segmentedControl` | string | text | options, optionsFrom | no / no | — |
| `buttonGroup` | string | text | options, optionsFrom | no / no | — |
| `cardSelect` | string | text | options, optionsFrom | no / no | — |
| `multiSelect` | json | jsonb | options, optionsFrom, minSelections, maxSelections | no / no | — |
| `checkboxGroup` | json | jsonb | options, optionsFrom, minSelections, maxSelections | no / no | — |
| `alignment` | string | text | — | no / no | — |
| `tags` | json | jsonb | minItems, maxItems | no / no | — |
| `country` | string | text | — | no / no | — |
| `language` | string | text | — | no / no | — |
| `locale` | string | text | — | no / no | — |
| `currency` | string | text | — | no / no | — |
| `timezone` | string | text | — | no / no | — |
| `time` | string | text | — | no / no | — |
| `duration` | number | double precision | min, max, unit | no / no | — |
| `dateRange` | json | jsonb | — | no / no | — |
| `dateTimeRange` | json | jsonb | — | no / no | — |
| `timeRange` | json | jsonb | — | no / no | — |
| `geolocation` | json | jsonb | — | no / no | — |
| `geoJSON` | json | jsonb | geometry, maxBytes, maxPositions | no / no | — |
| `address` | json | jsonb | — | no / no | — |
| `bigInteger` | bigInteger | numeric | precision, minValue, maxValue | yes / yes | admin |
| `decimal` | decimal | numeric | precision, scale, roundingMode, minValue, maxValue | yes / yes | admin |
| `money` | json | jsonb | precision, scale, roundingMode, currencies | no / no | — |
| `numberRange` | json | jsonb | min, max | no / no | — |
| `decimalRange` | json | jsonb | precision, scale, roundingMode, minValue, maxValue | no / no | — |
| `date` | date | date | — | yes / yes | admin |
| `datetime` | datetime | timestamp | — | yes / yes | admin |
| `link` | string or group | text or group columns | types, models, label, target, rel | no / no | — |
| `json` | json | jsonb | — | no / no | — |
| `mediaFraming` | json | jsonb | — | no / no | — |
| `table` | json | jsonb | columns, maxColumns, maxRows, allowedColumnTypes | no / no | — |
| `barcode` | string | text | preset | yes / yes | text |
| `qrCode` | string | text | preset | yes / yes | text |
| `iban` | string | text | preset | yes / yes | text |
| `bic` | string | text | preset | yes / yes | text |
| `taxId` | string | text | country | yes / yes | text |
| `postalCode` | string | text | country | yes / yes | text |
| `isbn` | string | text | preset | yes / yes | text |
| `issn` | string | text | preset | yes / yes | text |
| `orcid` | string | text | preset | yes / yes | text |
| `doi` | string | text | preset | yes / yes | text |
| `ipAddress` | string | text | preset | yes / yes | text |
| `domain` | string | text | preset | yes / yes | text |
| `hostname` | string | text | preset | yes / yes | text |
| `uuid` | string | text | preset | yes / yes | text |
| `semver` | string | text | preset | yes / yes | text |
| `cron` | string | text | preset | yes / yes | text |
| `mimeType` | string | text | preset | yes / yes | text |
| `gradient` | json | jsonb | preset | no / no | — |
| `colorPalette` | json | jsonb | preset | no / no | — |
| `socialLink` | string | text | hosts | yes / yes | text |
| `signature` | json | jsonb | preset | no / no | — |

## Sensitive fields

### Example Usage

Keep an internal customer reference available to authorized document readers while excluding it from standard content transfer and revision inspection.

```ts
import { Model } from 'aonida'
import { text } from 'aonida/fields'

export const customer = Model.collection({
  name: 'customer',
  fields: {
    name: text({ required: true }),
    internalReference: text({ sensitive: true }),
  },
})
```

Use a private root leaf. Nested declarations, relationships, user references, links, rich text, structural containers, literal defaults, public projection and explicit change tracking are rejected at initialization. Sensitive fields cannot supply declarative conditions, computed dependencies or dependent defaults. Filtering, sorting and transfer by these fields are unavailable. Required predicates and contextual choice providers receive a document without sensitive keys. Trusted validation code can inspect the effective document. Candidate validation suppresses advisory messages for the entire model because callbacks can read sibling values.

Storage remains plaintext. Configure read and write permissions separately. Restrict application callbacks and logs accordingly. Changing this flag does not erase historical exports or database snapshots.
