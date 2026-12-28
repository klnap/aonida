# Dashboard Inspector

Open **Inspector** in a development Dashboard. Search by target ID, owner, contribution, operation or filter. Select a result with the keyboard or choose **Pick target** and click a registered element. The picked click does not activate the control. Escape cancels picking. Escape again closes the panel and returns focus to the launcher.

The outline uses the existing host element. Components and fragments without a direct host stay searchable. A target can exist in the catalog even if the current screen does not mount it. The panel distinguishes the declared plan from the entries selected for each mounted point. Selection alone does not prove that a component returned visible content.

Use **Copy ID** for the canonical target or **Copy extension declaration** for a public import and a starter plan entry. Supply the named component, customize its IDs and register it with your Dashboard. A single selected point contributes its model, view and field filters. A zone receives an addition and an element receives a replacement. Review the [position and move rules](extension-plan.md) before changing the destination.

Registration conflicts fail before the panel mounts. Check the two contribution IDs in the compiler error and narrow their scopes or remove the redundant operation. For a registered but inactive contribution, compare its filters with the current model, view and field and check whether its module is enabled.

The development panel uses the current router and query client. It shows route IDs and lifecycle counts without query payloads, document IDs or search values. Production builds omit the panel.
