# Dashboard design system

Use `aonida/ui` for shared Dashboard components and `aonida/icons` for SVG icons. Import route, extension, and injection-zone contracts from `aonida/dashboard`.

```tsx
import { Button, Input, StatusBadge } from 'aonida/ui'
import { Plus } from 'aonida/icons'
```

The existing framework includes both entry points and the compiled stylesheet. For an extension stylesheet, import `aonida/dashboard.css` and include the extension sources in Tailwind. Use Medusa preset utilities such as `text-ui-fg-subtle`, `bg-ui-bg-base`, `border-ui-border-base`, and `shadow-elevation-card-rest`. The preset supplies the light and dark values. The Dashboard uses Archivo Variable and retains the aonida brand assets.

The owned components follow the shadcn implementation model, with native HTML for simple markup and Base UI 1.9.0 for standard interactions. Use the same Button, field controls, overlays, Typography, Table, and DataTable across features. React Aria Components 1.23.0 supports the virtualized taxonomy tree with keyboard and drag-and-drop interactions. Keep TanStack Table and the existing editing, validation, and persistence behavior for structured content.

The reference is [Medusa 2.23.2, npm source commit `fc1664f34a52bcce312423ea752c6d7170a401a3`](https://github.com/medusajs/medusa/tree/fc1664f34a52bcce312423ea752c6d7170a401a3). The framework pins `@medusajs/ui-preset` and `@medusajs/icons` to 2.23.2. Medusa UI 4.3.2 and Dashboard routes informed typography, control states, navigation, tables, and modal layout. The application uses its own routing, overlays, table state, and feature integrations. Its canonical components define the product conventions independently of future upstream changes. Existing content icon IDs resolve against their Medusa equivalents without rewriting stored content.

Medusa’s DataGrid, ConfigurableDataTable, and LayoutComposer were reviewed alongside routes that use them. The owned grids retain Schema and TanStack column behavior, and the composer keeps aonida’s persisted section and injection-zone contracts. Modal route state stays in TanStack Router, while Base UI handles the overlays and focus. Reuse these existing seams when extending the Dashboard.

## Component styles

Use Tailwind Variants 4.1.0 for shared variant recipes. Static components can use literal classes and `cn` from `tailwind-variants/merge` when they need optional classes or caller overrides. Variant recipes apply `className` as the final override. Keep Base UI and React Aria state callbacks intact.

`StatusBadge` uses slots for its outer label and semantic marker. Joined toggle items extend the shared Toggle recipe. The Button recipe picks one Medusa typography utility per size. The built-in Tailwind Variants merger handles semantic colors, shadows, dimensions, and state modifiers without a custom config.

## Component playground

The Playground app opts into the [UI Playground](http://127.0.0.1:4178/dashboard/ui-playground). It uses the same canonical components as the Dashboard, including the shared table, form, prompt, and overlay patterns. Use the Dashboard theme selector to inspect light and dark states. The full icon catalog loads when its showcase or field editor opens.

## Document fields

Use the editor’s shared `FieldLayout` for the label, optional or localization indicators, field actions, description, control, and validation message. Editable fields reserve one line under the control at the message’s own line height. Longer errors wrap and extend the field naturally. Keep this space in the composition so search and toolbar inputs retain their original height.

`FieldError` uses `ExclamationCircleSolid` in a leading column with `txt-small` and `text-ui-fg-error`. Associate the error ID with the control through `aria-describedby` and apply `aria-invalid` using the existing form state. Nested and localized field paths continue to identify the relevant control and error.
