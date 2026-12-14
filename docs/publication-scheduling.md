# Publication scheduling

Publication schedules are persisted editorial intent. They reference a logical document and frozen locale set; they do not contain another copy of document content. Scheduling is available only for publishing-enabled models and uses the existing Local API publication and unpublication operations.

## Review and execution

Creation requires the current document version, a future ISO 8601 instant, an explicit IANA time zone, the selected locales, the shared-field choice, and a fresh impact token for each selected locale. Locale registration is frozen by storing the selected locale codes. Execution rejects a removed locale, changed document version, changed scoped content, changed impact, or a later editorial publication intent. Review the current document and create a new schedule after a conflict.

The document editor can create scheduled publish, unpublish, or publication-window operations from the publication actions menu. The date/time input is resolved in the selected IANA zone; nonexistent local times during a daylight-saving gap are rejected, and an ambiguous time uses its earlier instant. The editor displays the reviewed version, locales, shared-field choice, and upcoming/active/failed state. Pending schedules can be rescheduled or cancelled; eligible failures can be retried with a version check.

Scheduled publication or unpublication of several locales for one document runs in one Local API transaction. The database writes, revisions, activity rows, and existing Outbox records commit together. Public-content hooks run after commit. If any locale fails validation or authorization, that phase rolls back as a whole. A publication window has two separate phases: its start publication and end unpublication each commit independently.

Schedule state and job invocation state are separate durable records. PostgreSQL Jobs is the authoritative executor. Duplicate delivery is safe through job claims, schedule state/version checks, idempotency keys, and checks for already completed publication effects. A publication window captures a separate unpublish impact token after its own start phase commits; the end phase compares that frozen impact before removing availability. The runner does not promise execution at an exact second. Due work runs when a worker next processes a batch; application downtime can delay it. If the entire publication window has elapsed before its start is processed, the schedule expires without briefly publishing the content. If an end is delayed, content may remain public until the unpublication job runs. A newer manual publication is left untouched.

The recorded schedule owner must retain the applicable publication permissions and record and locale access at execution time. The worker resolves the owner's current native roles and runs the Local API operations with that trusted user context. Schedule management is limited to the owner or a user with the explicit manage-any permission.

## Current limits

- A publication window is a requested availability period, not an exact-time guarantee.
- PostgreSQL and the native bounded runner are sufficient. Optional BullMQ only wakes that runner and never owns invocation state.
- Publication schedules currently target one document. Multi-document coordinated releases are a separate capability and are not implemented by this API.
- The Dashboard provides schedule actions and status on a document and the cross-document Content Calendar. The calendar reads bounded execution-time ranges from publication schedule records; a window renders its stored publication and unpublication instants as separate boundaries.
- Schedule creation, rescheduling, cancellation, and retry persist the schedule generation and its PostgreSQL job in one transaction. A failed enqueue or update rolls both back, so there is no externally visible half-modified schedule state.

Create and apply the generated forward-only migration through the application's normal migration workflow. Runtime startup never applies it.
