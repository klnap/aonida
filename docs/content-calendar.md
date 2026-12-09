# Content Calendar

The Dashboard Content Calendar is a read-only projection of existing publication schedule and Content Release records. It creates no events, schedule state, jobs or recurrence rules. General background jobs are excluded. Publication windows appear at their persisted publication and unpublication instants; scheduled releases appear at their persisted `scheduledAt` instant.

The HTTP projection queries each existing store with a half-open UTC instant range. The month grid requests only the visible Monday-to-Sunday weeks, including adjacent-month days; week and 30-day agenda views use their visible local dates. Database queries use `starts_at`/`ends_at` and `scheduled_at`, not creation history. Model, locale, event-type and status filters are applied to that bounded result. Authorized underlying documents are fetched in batches of at most 100 per model and locale. Range indexes cover all scheduling statuses so completed and cancelled events remain efficient to query. The response has no total count, and unauthorized records are omitted before event metadata reaches the Dashboard.

The configured project scheduling timezone is the initial display timezone. Editors can choose a separate display timezone without changing stored schedule instants. Local calendar boundaries are converted to UTC before querying; event instants are grouped and rendered in the display timezone. Existing schedule timezone values remain visible in details. Conversion uses the shared zoned-time resolver, including its earlier-instant choice for ambiguous local times and its rejection of nonexistent wall times; calendar day-boundary conversion advances across a midnight gap to the first valid wall time.

Calendar view, filters and display timezone are persisted in workspace-scoped browser preferences. Date, time and weekday labels use the Dashboard language. Schedule and release mutation screens invalidate the visible calendar query; while an event is near execution, the calendar refreshes periodically to reflect engine status changes.

## Authorization boundary

The projection requires the existing authenticated Management boundary. Publication schedules are visible to their owner or a user with `publication:schedule-manage-any`, and their underlying model requires `documents:read` plus `model.<model>:read`. Content Release metadata follows the existing detail boundary: its owner or a user with `documents:write` may see it, and every underlying document must also pass the same model-read check. Missing underlying documents are omitted. A configured title field is read only when its `field.<model>.<field>:read` grant is present; otherwise the event uses the logical model and document identity. Calendar cancel and retry actions call the existing version-checked schedule operations.

The current grant contract has no locale-scoped document read decision. AUTH integration must add a trusted server-side decision for each `(model, documentId, locale)` and apply it before producing event identities, locale values, document titles, filter choices or per-day counts. Multi-locale schedules must retain only authorized scopes; a release should be omitted unless all of its entries and scopes are authorized, or represented only through an explicitly approved safe projection. Field-level checks must cover any title or other document-derived label. The check must run on every request and must use the current trusted principal; browser filters and route visibility are not authorization. Until AUTH supplies this contract, model-level calendar visibility cannot represent narrower per-locale grants.

## Current limits

- The calendar is read-only except for existing schedule cancel and retry actions. It has no drag-and-drop rescheduling or independent editor.
- Event filter choices are derived from events returned for the visible range, with a retained selected value preserved when navigating to a range that has no matching event.
- Date-range store reads cap each source at 1,000 records. Very dense periods can be truncated; there is no count or pagination metadata in the current response.
- Schedule and release detail navigation goes to their existing Dashboard workspaces. No new detail route or lifecycle is introduced.
- Final record- and field-level authorization depends on the AUTH worktree integration described above.
