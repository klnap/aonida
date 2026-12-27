# Encryption and data protection

Aonida encrypts selected model values at the PostgreSQL boundary. Configuring encryption also protects framework cache payloads. No service, worker, extra pool or module is required. With no encryption configuration and no protected fields there is no key initialization or protection catalog query.

## Example Usage — customer contacts

A support team needs the customer’s email and telephone in the editor. Its directory lists a separate display name. Prevent duplicate addresses while keeping contact details out of database dumps taken **after** the transition.

Generate a key in a private directory outside the project. The command creates a new file exclusively with mode 0600 on POSIX. It writes one base64 string without a newline. It never prints the key and refuses overwrites.

```sh
bun run aonida encryption:key:generate "$HOME/.secrets/customer-key"
```

Supply its contents as AONIDA_ENCRYPTION_KEY through the deployment’s secret manager. Set DATABASE_URL independently. Use a separate random secret per application and environment.

```ts
import { Config, Model } from 'aonida'
import { text, email, telephone } from 'aonida/fields'

const customer = Model({
  name: 'customer',
  encrypted: true,
  schema: {
    firstName: text({ required: false }),
    lastName: text({ required: false }),
    email: email({ required: true, unique: true }),
    phone: telephone({ required: false }),
    internalNotes: text({ required: false, sensitive: true }),
    publicName: text({ required: false, encrypted: false }),
  },
})

export default Config({ models: [customer], encryption: { key: process.env.AONIDA_ENCRYPTION_KEY! } })
```

The example keeps the existing document localization default. Uniqueness applies per locale. For a single global address use a shared field with field localization or an unlocalized model. The display name still needs separate read or public permissions.

The same rules apply to singletons. An omitted or false model setting leaves ordinary fields unencrypted. True protects eligible payloads. An explicit field boolean wins in all cases. With no model setting, `email({ encrypted: true, unique: true })` protects just the address. Use `email({ encrypted: true, sensitive: true })` when existing disclosure restrictions should apply as well.

## Threat model and boundaries

A storage reader without keys can observe schema, IDs, table membership, locale, version, timestamps, state, nulls, sizes, access patterns, references and changes. Protected bytes use AES-256-GCM via node:crypto. Version 1 has a one-byte version, a one-byte key ID length, an ASCII ID, a fresh random 96-bit nonce, ciphertext and a 128-bit tag. The authenticated header includes the ID and nonce. Limit each derived AES key to well below 2³² encryptions across all replicas, including cache writes and retries. Rotate earlier in high-volume installations. The framework does not count global invocations.

HKDF-SHA-256 derives separate field, cache and exact-match keys. The namespace defaults to `default`. Set an immutable `namespace` when appropriate. Keys must be canonical standard base64 encodings of 32 random bytes. Identifiers accept 1–48 ASCII letters, digits, dot, hyphen or underscore. A ring holds at most 32 entries. Protect the ring independently from authentication, API, cursor and cache integrity secrets. Runtime key derivation happens during application compilation. Missing mandatory settings fail configuration. An unavailable retained ID or invalid authenticated frame aborts the data operation. No automatic production key or plaintext retry exists.

Field authentication binds the physical document table, logical path, document ID, locale for localized columns and any comparison token. Shared data follows the parent across translations. Draft, published and historical copies share this context so SQL can overlay revisions and compare publication bases. Moving a model between an application, a local module and a package preserves access if those identities and keys remain stable. Duplicating logical content encrypts it under the destination identity. Restoring a revision uses normal authorization, validation and writes. This format cannot detect replay within the same identity, deletion, null replacement or a dishonest database returning an incomplete index. Keep PostgreSQL trusted for query integrity and permissions.

The process sees authorized logical values. A compromised process, an authorized export recipient, TLS termination, client screenshots, compromised browser storage and arbitrary application code are outside this boundary. Restrict SQL tracing, heap dumps, access logs and error reporting. Never include decrypted data in job arguments, workflow steps, comments, notifications, custom audit records, translation requests, telemetry, cache keys, arbitrary hooks or application-owned projections. Use document IDs and resolve them under current policy. These surfaces accept application-defined data and have no automatic field provenance. Database disk, WAL, backup, object storage and network protection remain operator responsibilities.

## Existing protection and scope

| Area before field encryption | Assessment | Contract after integration |
| --- | --- | --- |
| Passwords, browser sessions, recovery, machine tokens | Implemented and reusable | Keep Argon2id, legacy verification, purpose-bound session MACs and high-entropy token digests independent. |
| Provider credentials, login secrets, deployment storage | Partial | Operators inject separate secrets and protect volumes and backups. No general credential vault or disk encryption. |
| Model storage and revision JSON | Missing confidentiality | Protect selected values and snapshots. Preserve existing permission checks and transaction boundaries. |
| Cache integrity and confidentiality | Reusable integrity, missing confidentiality | Retain provider signatures and authenticate encrypted values and journals before decoding. |
| Sensitive policy, access, logging and activity | Partial | Preserve restricted operations, redact protected change values and key names. Application-authored log messages still require review. |
| Search, derived fields and reference projections | Plaintext projection incompatible | Exclude protected inputs and rebuild historical search. Keep necessary reference IDs visible. |
| Audit events, webhooks, queued work and outbox | Partial | Keep native metadata events. Custom payloads have no automatic field provenance. |
| Transfer and administration | Partial | Retain authorized synchronous delivery. Refuse background artifacts and suppress protected browser recovery values. |
| CLI and diagnostics | Reusable inspection, missing encryption checks | Inspect the compiled policy offline. Use database audit and verification for stored data. |

## Field capabilities

Use the [99-factory inventory](field-inventory.md) for logical types, supported validation, locale and transfer behavior. These additional rules take precedence for protected fields. This is a compiler capability classification. End-to-end evidence covers representative types.

| Family and helpers | Protected representation | Equality and constraints |
| --- | --- | --- |
| text, textarea, email, telephone, url, externalReference, color, icon, code, markdown, partialDate, year, month, country, language, locale, currency, timezone, time, alignment, select, radioGroup, segmentedControl, buttonGroup, cardSelect, non-routing slug | One bytea | Exact where the original scalar accepts an index |
| integer, number, percentage, slider, rating, duration, boolean, date | One bytea | Same scalar rule |
| barcode, qrCode, bic, postalCode, isbn, issn, orcid, doi, ipAddress, domain, hostname, uuid, semver, cron, mimeType, socialLink | One bytea per scalar | Same scalar rule |
| iban, taxId, signature | One bytea | Fixed sensitive policy, no user filtering |
| decimal, bigInteger, datetime, measurement | One bytea, no plaintext numeric base | No exact or ordered index |
| primitiveList, dictionary, union, multiSelect, checkboxGroup, tags, json, richText, address, money, dateRange, dateTimeRange, timeRange, numberRange, decimalRange, geolocation, geoJSON, schedule, recurrence, embed, mediaFraming, gradient, colorPalette, table | One authenticated JSON value in bytea | No subfield lookup |
| array, blocks | One bytea including ordered elements, stable IDs and nested values | No nested overrides or cross-row lookup. Existing intra-array validation remains |
| group, dimensions | Flattened encrypted leaves, each inherits the group setting | Per eligible leaf. An explicit child override wins |
| quantity | Group with a static unit default | Exclude or replace with individual fields and a runtime initializer |
| link | Scalar or flattened structured link | Only eligible scalar storage. Reference identities can appear in the integrity projection |
| generated, computed | Generated output uses its stored result type. Computed has no column | Reject protected computation inputs and explicit or inherited encryption on computed fields |
| identifier, userReference, reference, media, image, video, audio, file, gallery, imageMap | Structural identity, relationships, asset or reference-bearing metadata | Explicitly exclude structural fields from protected models. Protect additional business payload in separate fields |
| Custom types | Registered reference-free types follow their physical type | Opaque reference types fail compilation |

Primary keys, locale keys, ownership and relationship identifiers, publication controls, path slugs, ordering infrastructure, native uploads and authentication profiles must retain their native contracts. No blanket encryption of these stores. A conflicting declaration fails compilation. Reference-bearing rich text keeps the body encrypted while necessary target IDs and usage paths remain visible. Review those metadata disclosures independently. Groups with protected descendants reject static group defaults and public group projections. Avoid putting private defaults in code. Use validated server initializers. Static defaults on protected fields are rejected.

Values pass existing normalization and validation before encryption. SQL null remains null. Other values use the JSON representation of the logical type, including exact numeric strings, Unicode, false, zero, timestamp strings and ordered arrays. A plaintext frame is limited to 16 MiB. JSONB snapshots use PostgreSQL hex bytea strings and can be larger. A protected field skips automatic public and administrative search. Explicit full-text projection, fuzzy, prefix, substring, range and sorting are unsupported. No filtering by decrypting a table. Use a separately reviewed plaintext display field for search. Direct public Content API SQL exposure of encrypted values is rejected. Authorized Local and Management paths return logical values under existing policy. Sensitive fields retain separate exclusions from user queries, derived values, transfer and history detail.

### Example Usage — exact matching

For a protected address, set unique or index on the field. Query the Local API with `where: { email: { eq: 'customer@example.org' } }` and a permitted locale. Use the same normalized value as stored. Equality is case-sensitive and does not add case folding. Supported scalar operators are eq, ne, in, notIn and isNull. Null checks need no lookup. A composite index enables tokens for its eligible members. PostgreSQL enforces ordinary and composite uniqueness atomically on the current relational rows. For draft models this reserves published values at publication. Independent drafts can conflict when published.

Each selected lookup stores a keyed 256-bit HMAC and leaks equality and frequency within the field across documents and locales. Locale participates in the localized unique constraint. A publishing field without a lookup carries a per-document comparison HMAC for logical change detection. Equal values across revisions of that document are therefore linkable. Avoid indexing low-entropy values unless this is acceptable. Exact columns carry a non-secret identifier for the index key in their physical names. Review DDL against each target key namespace. Do not copy key-dependent column names between environments using different index material. Never share keys to make a migration portable.

### Example Usage — shared cache

With the customer configuration above, adding an existing framework cache provider automatically protects coordinated payloads and TTL journals. Memory, SQLite, Redis and Valkey use binary frames. PostgreSQL and text providers keep the existing text contract using base64url. The codec serializes, optionally compresses, signs using the independent provider MAC, then encrypts. Slot identity is authenticated. The reader authenticates, checks the inner MAC and bounds decompression before parsing. Existing compression thresholds and Zstd level 1 with gzip fallback apply. PostgreSQL can now compress before encryption because TOAST sees opaque data. Set provider compression to false when attacker-controlled and private data share an observable record. Compression can leak length correlations.

Logical size limits are unchanged. Physical limits allow envelope overhead. Compare-and-set uses the bytes read from the provider. Old plaintext slots use a different key namespace. Drain old replicas, purge old persistent namespaces and backups or expire them under the retention policy. During rotation deploy all read keys first. Unsupported versions bypass cache instead of replacing undecodable data. Do not rely on cache invalidation between deployments with incompatible journals. Provider secrets and authorization partitions still apply. The in-process OpenAPI cache contains static public metadata only. Direct provider.open calls do not use the coordinator. Memory encryption gives no protection against a process holding the keys.

## Example Usage — upgrading an existing database

A company has unencrypted contract notes, drafts, historical revisions and search entries. The owner wants to protect one field without publishing drafts or changing version numbers.

1. Rehearse on an isolated restored database. Back up the database, media, keys and owner migration artifacts separately. Drain writers, readers, workers, scheduled publications and old replicas for the entire cutover. Review retained modules and custom triggers. Never run conversion implicitly on startup.
2. Declare the target field encrypted. Use the existing inspector and migration history. Automatic destructive changes are guarded. In a reviewed migration belonging to that model’s owner, add the nullable bytea destination and any exact column and unique or composite index listed by the inspector. Preserve the existing source. Add the indicated protect marker as a boolean NOT NULL DEFAULT true to the affected physical table and to the revision table if present. The inspector lists markers in protect then disclose order. Include the backing table and writable projection for models using reference views. Stage one field per conversion. Do not mix field type changes with conversion.
3. Apply the staging migration. If installed, fully rebuild search against the protected schema with `aonida search:reindex`. The full rebuild replaces sources and triggers and clears old entries. A scoped reindex cannot establish a changed schema. Stop on any error.
4. Run the preflight and apply commands below. The unflagged conversion is a read-only simulation. The apply command copies source values, converts revision and inline base snapshots and redacts legacy operation before/after values for the same root. This intentionally reduces activity detail. It leaves source columns intact until the final explicit migration. Compare protected row counts and verify authentication, indexes, nulls, constraints and application reads on the restored copy.
5. The CLI processes 50 rows per transaction under a maintenance advisory lock with row locks. Committed marker changes survive interruption. Repeat the same command under the same schema and keys. Require zero remaining marked rows in every affected table and verify all models before retiring source columns or markers. Do not restore service while any conversion is incomplete. A marker is a staging contract and must be fresh, non-null and true initially. The CLI does not own DDL or advance migration history.
6. In the reviewed final owner migration drop only reviewed old columns, obsolete indexes, defaults and markers. Review generated SQL for search dependencies and verify an empty replay through both migrations. Check migration status, rebuild derived references as required, run verification again, check authorization and remove historical caches and transfer artifacts before resuming traffic.

```sh
aonida models:inspect contract --encryption --json
aonida models:inspect contract --database --json
aonida encryption:convert contract notes protect
aonida encryption:convert contract notes protect --apply
aonida encryption:verify contract --json
```

For declassification, keep the encrypted definition and keys while staging an empty, nullable logical column of the original type, its reviewed constraints and the **disclose** markers. Explicitly approve the plaintext exposure, then use `encryption:convert contract notes disclose` followed by the same command with `--apply`. Snapshot values become plaintext. Verify the new representation in isolation, retire the protected columns and switch the model definition before reopening access. Stop on precision, type, marker or uniqueness mismatches. Conversion reads PostgreSQL timestamps as UTC strings with six fractional digits. Application validation still governs new inputs. Use a reviewed lossless owner migration for generated measurements, existing reference projections or custom storage. Never infer encryption from a string prefix. Do not feed already protected snapshots into a fresh protect run.

New encrypted fields on fresh tables use the ordinary schema generator. Removing a protected field, changing lookup capability, moving a field between shared and localized scope or renaming a path or table requires an explicit reviewed owner migration. Preserve historical field definitions until history is converted. Use an isolated logical copy under both definitions for context changes. There is no automatic rename or lost-key recovery. A code-only module relocation with unchanged storage needs no re-encryption. Follow [progressive modularization](progressive-modularization.md) for owner adoption.

Conversion does not erase historical WAL, old heap pages, snapshots, public caches, replicas, deleted files, exports, search backups, audit archives or pre-existing browser recovery records. Inventory and retire them under the applicable retention policy. A rollback to a database backup must restore matching keys, binaries, migrations, search and cache state. Keep deployment closed until a recovery rehearsal succeeds.

## Example Usage — rotating a customer key

First distribute both keys to every reader with the old ID still active. The short form uses ID `default`. Then switch writers to the new ID. Keep the index derivation input fixed across the switch. For an original one-key installation this is the old root. To permit independent retirement of field roots, set a separate random indexKey from day one. A compromised old root that also supplies indexKey requires a separately reviewed index rebuild.

```ts
import type { EncryptionConfig } from 'aonida'

export const encryption: EncryptionConfig = {
  activeKey: 'next',
  keys: { default: process.env.OLD_KEY!, next: process.env.NEW_KEY! },
  indexKey: process.env.OLD_KEY!,
}
```

```sh
aonida encryption:rotate customer --json
aonida encryption:rotate customer --apply
aonida encryption:verify customer --json
```

The first command counts old envelopes. Apply rewraps only old versions. A restart scans from the beginning and skips current frames. Verification authenticates every non-null active model value and snapshot, checks exact tokens and reports the count under previous IDs. It does not certify external storage. Use a maintenance window, repeat for each active and retained owner before removing any key and require zero previous values. Retain recovery keys for backups. Never reassign an ID. Rotation does not advance editorial timestamps, versions, publication state or revision counts. Database triggers may invalidate projections. Allow caches under old keys to expire or flush them securely.

## Example Usage — editors and data exchange

An authorized editor sees “Encrypted in storage” alongside the phone label, and a distinct sensitive indicator where applicable. Normal editors, validation, field leases and server autosave use logical values. Protected values are excluded from new browser draft recovery entries. Revisions still support authorized comparisons for tracked fields. Activity retains changed paths and redacts values. Confidential sources are excluded from translation drift fingerprints. Avoid translating confidential values with an external provider.

Synchronous import and export use existing access checks. An authorized export contains plaintext. Deliver it securely. Background file transfer is refused for protected models because its file store and queued filter requests can contain plaintext. Drain or cancel pre-existing transfers and dispose of old artifacts. Jobs and workflows should carry identities only. Native change webhooks carry identity and public routing metadata. Re-check field and locale grants before delivering values through custom APIs or MCP tools.

## Design references

The storage boundary follows the separation between serialization and encryption in [Open Mercato record sealing](https://github.com/open-mercato/open-mercato/blob/9906efdbe7545f7f1be66bcef97846a8f8f6def1/packages/cache/src/record-sealing.ts), with its [AES implementation](https://github.com/open-mercato/open-mercato/blob/9906efdbe7545f7f1be66bcef97846a8f8f6def1/packages/shared/src/lib/encryption/aes.ts) and [key checks](https://github.com/open-mercato/open-mercato/blob/9906efdbe7545f7f1be66bcef97846a8f8f6def1/packages/shared/src/lib/encryption/keyPolicy.ts) reviewed for failure handling. Aonida has no tenant KMS subscriber. The [Laravel encrypter](https://github.com/laravel/framework/blob/2543302ad08daa6f50d3c1631ec50cbb664f2d69/src/Illuminate/Encryption/Encrypter.php) supports previous keys. Here an authenticated ID selects a single key. See [Node crypto](https://nodejs.org/api/crypto.html), [Bun compatibility](https://bun.sh/docs/runtime/nodejs-compat), [PostgreSQL binary types](https://www.postgresql.org/docs/18/datatype-binary.html), [CipherSweet security considerations](https://ciphersweet.paragonie.com/security), [OWASP cryptographic storage](https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html) and [secrets management](https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html).

## Example Usage — package installation

A supplier can deliver [one encrypted stock migration](external-modules.md#schema-extensions-and-upgrades) to several customers. New independent owner histories carry logical lookup identifiers. The registered migration runner resolves physical names, including compound indexes, against each site's configured key binding. Each site keeps its field keys and index key outside the package. Existing application migrations, hard-coded historical SQL and catalog adoption evidence keep their original binding.

Use the same index key across field key rotations. A mismatched physical lookup prevents normal startup. An incorrect retained decryption key can first fail when the corresponding ciphertext is read. Verify old records and revisions before reopening traffic. Changing the index key requires a separately reviewed offline conversion of lookups, authenticated values and history. There is no automatic rotation command.
