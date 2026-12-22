# Content Calendar

The Dashboard Content Calendar is a bounded projection of existing publication schedule and Content Release records. It creates no events, schedule state, jobs or recurrence rules. General background jobs are excluded. Publication windows appear at their persisted publication and unpublication instants; scheduled releases appear at their persisted `scheduledAt` instant.

The HTTP projection queries each existing store with a half-open UTC instant range. The month grid requests only the visible Monday-to-Sunday weeks, including adjacent-month days; week and 30-day agenda views use their visible local dates. Database queries use `starts_at`/`ends_at` and `scheduled_at`, not creation history. Model, locale, event-type and status filters are applied to that bounded result. Authorized underlying documents are fetched in batches of at most 100 per model and locale. Range indexes cover all scheduling statuses so completed and cancelled events remain efficient to query. The response has no total count, and unauthorized records are omitted before event metadata reaches the Dashboard.

The configured project scheduling timezone is the initial display timezone. Editors can choose a separate display timezone without changing stored schedule instants. Local calendar boundaries are converted to UTC before querying; event instants are grouped and rendered in the display timezone. Existing schedule timezone values remain visible in details. Conversion uses the shared zoned-time resolver, including its earlier-instant choice for ambiguous local times and its rejection of nonexistent wall times; calendar day-boundary conversion advances across a midnight gap to the first valid wall time.

Calendar view, filters and display timezone are persisted in workspace-scoped browser preferences. Date, time and weekday labels use the Dashboard language. Schedule and release mutation screens invalidate the visible calendar query; there is no polling. Reopen or refresh the view for worker-side changes.

## Authorization boundary

The projection requires the existing authenticated Management boundary. Publication schedules are visible to their owner or a user with `publication:schedule-manage-any`, and their underlying model requires `documents:read` plus `model.<model>:read`. Content Release metadata follows the existing detail boundary: its owner or a user with `documents:write` may see it, and every underlying document must also pass the same model-read check. Missing underlying documents are omitted. A configured title field is read only when its `field.<model>.<field>:read` grant is present; otherwise the event uses the logical model and document identity. Calendar cancel and retry actions call the existing version-checked schedule operations.

The Management route requires a signed-in administrator. The projection passes the authenticated context to bounded draft reads. All scopes of a release must pass. A model and locale filter must match the same release entry. Tag filtering requires the existing catalog and assignment grants and uses one additional batched query per group of candidate documents. Responsible-user filtering is limited to the current user. See schedule or release details for ownership.

## Current limits

- Each source returns at most 1,000 records. Narrow the date range in dense periods. The calendar exposes no global counts.
- Windows have separate start and end events. An intervening day has no invented event. The schedule status is authoritative at both boundaries.
- Use the existing modal to confirm a new operation or reschedule a selected event. Dragging is disabled because a window may include two consequential times and a change of publication scope needs review. Releases retain their own scheduling and review controls.

See [Dashboard usage](aonida/dashboard.md#content-calendar).
