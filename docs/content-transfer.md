# Native content transfer

Content transfer is an opt-in backend capability. Register a native module with the ID `content-transfer`; the resulting runtime exposes `runtime.transfer`. Without that module the runtime has no transfer service. The current service is a bounded synchronous JSON foundation intended for trusted server-side callers that already have a native authorization decision.

## Current contract

The canonical envelope is `{ "format": "aonida-content", "version": 1, "documents": [...] }`. A document identifies its model and logical ID. Unlocalized content uses `data`; localized content uses `shared` and a locale-keyed `locales` map. JSON values retain null, empty strings, arrays, booleans and zero. Exact BigInteger, Decimal and Money values must be encoded using their native string representations. Version 1 rejects unsupported versions, duplicate model/ID pairs and over-limit values.

JSON parsing defaults to 16 MiB, 2,000 documents, depth 32 and 1 MiB per string value. Export is capped at 2,000 documents and fails instead of silently truncating. Export pagination uses the Local API; it is not snapshot-consistent while content changes. Input and output contain no binary assets.

Import modes are `create`, `update` and `upsert`. Update targets use document identity unless an explicitly selected unique top-level field is configured. Upsert requires an ID or that unique-field strategy; ambiguous matches and duplicate input identities fail per item. Import processes each document independently, reports partial outcomes, never publishes or deletes, and uses the native Local API for writes. Cancellation is observed between items and does not roll back completed writes. The caller must provide model, field and document authorization callbacks; importing by unique field also requires read access to that field.

Computed and generated fields are excluded from export and rejected as input. Unknown fields fail closed. Localized writes currently select one locale per import execution. Shared-field writes to localized models, multi-locale atomic transfers, validation-only dry runs, CSV field mapping/execution, XLSX, background jobs, transfer artifact storage, Management API routes, SDK methods, and Dashboard workflows are not implemented by this backend foundation. Do not treat the current JSON export as a full all-locales round trip or as a substitute for field-level authorization.

The branch has no native Jobs or Notifications contracts to integrate. Any later asynchronous integration must preserve initiating-principal authorization, report per-item outcomes, and treat cancellation as stopping future items rather than rollback.
