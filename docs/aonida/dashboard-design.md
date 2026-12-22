# Dashboard design system

Use `aonida/ui` for shared Dashboard components and `aonida/icons` for SVG icons. Import route, extension, and injection-zone contracts from `aonida/dashboard`.

```tsx
import { Button, Input, StatusBadge } from 'aonida/ui'
import { Plus } from 'aonida/icons'
```

The existing framework includes both entry points and the compiled stylesheet. For an extension stylesheet, import `aonida/dashboard.css` and include the extension sources in Tailwind. Use Medusa preset utilities such as `text-ui-fg-subtle`, `bg-ui-bg-base`, `border-ui-border-base`, and `shadow-elevation-card-rest`. The preset supplies the light and dark values. The Dashboard uses Inter and retains the aonida brand assets.

The owned components follow the shadcn implementation model, with native HTML for simple markup and Base UI 1.9.0 for standard interactions. Use the same Button, field controls, overlays, Typography, Table, and DataTable across features. React Aria Components 1.23.0 supports the virtualized taxonomy tree with keyboard and drag-and-drop interactions. Keep TanStack Table and the existing editing, validation, and persistence behavior for structured content.

The reference is [Medusa 2.23.2, npm source commit `fc1664f34a52bcce312423ea752c6d7170a401a3`](https://github.com/medusajs/medusa/tree/fc1664f34a52bcce312423ea752c6d7170a401a3). The framework pins `@medusajs/ui-preset` and `@medusajs/icons` to 2.23.2. Medusa UI 4.3.2 and Dashboard routes informed typography, control states, navigation, tables, and modal layout. The application uses its own routing, overlays, table state, and feature integrations. Its canonical components define the product conventions independently of future upstream changes. Existing content icon IDs resolve against their Medusa equivalents without rewriting stored content.

Medusa’s DataGrid, ConfigurableDataTable, and LayoutComposer were reviewed alongside routes that use them. The owned grids retain Schema and TanStack column behavior, and the composer keeps aonida’s persisted section and injection-zone contracts. Modal route state stays in TanStack Router, while Base UI handles the overlays and focus. Reuse these existing seams when extending the Dashboard.

## Use Cases

- A collaboration extension can group participant portraits with `AvatarGroup` and show a count of additional participants with `AvatarGroupCount`. Team Activity uses the same primitives.
- A collection toolbar can pair a Medusa icon with a labeled Button and display the current state in a Badge. The shared preset supplies keyboard focus and theme colors.

## Example Usage

Use an authorized image URL from the Dashboard client. When a name is visible beside a portrait, the default empty image alternative avoids repeating it. Initials remain available while the image loads or if it fails. For custom image handling, compose `AvatarImage` inside Avatar instead of passing `src`.

```tsx
import { Avatar, Badge, Button, Container } from 'aonida/ui'
import { PencilSquare } from 'aonida/icons'

export function Reviewer({ name, photo, edit }: {
  name: string
  photo?: string
  edit: () => void
}) {
  return (
    <Container className="flex items-center gap-2">
      <Avatar src={photo} fallback={name.slice(0, 2)} />
      <span>{name}</span>
      <Badge>Reviewer</Badge>
      <Button type="button" onClick={edit}><PencilSquare aria-hidden />Edit</Button>
    </Container>
  )
}
```

Keep vendor imports inside the framework design system. Extensions can use Drawer, Dialog, FocusModal and the existing ColorPicker from `aonida/ui` without installing a second overlay implementation. The framework uses the official Medusa preset and icons directly. It does not currently ship the full `@medusajs/ui` runtime.

## Component styles

Use Tailwind Variants 4.1.0 for shared variant recipes. Static components can use literal classes and `cn` from `tailwind-variants/merge` when they need optional classes or caller overrides. Variant recipes apply `className` as the final override. Keep Base UI and React Aria state callbacks intact.

`StatusBadge` uses slots for its outer label and semantic marker. Joined toggle items extend the shared Toggle recipe. The Button recipe picks one Medusa typography utility per size. The built-in Tailwind Variants merger handles semantic colors, shadows, dimensions, and state modifiers without a custom config.

## Document fields

Use the editor’s shared `FieldLayout` for the label, optional or localization indicators, field actions, description, control, and validation message. Editable fields reserve one line under the control at the message’s own line height. Longer errors wrap and extend the field naturally. Keep this space in the composition so search and toolbar inputs retain their original height.

`FieldError` uses `ExclamationCircleSolid` in a leading column with `txt-small` and `text-ui-fg-error`. Associate the error ID with the control through `aria-describedby` and apply `aria-invalid` using the existing form state. Nested and localized field paths continue to identify the relevant control and error.

## ColorPicker

Import `ColorPicker` and its type `ColorPickerProps` from `aonida/ui` inside
the Dashboard. The required `label` names the trigger and popover. Use valid
hex strings for committed values, presets and the reset color.

```tsx
import { useState } from 'react'
import { ColorPicker } from 'aonida/ui'

function Examples() {
  const [brand, setBrand] = useState('#6366f1')
  const [preview, setPreview] = useState(brand)
  return <>
    <ColorPicker label="Accent" />
    <ColorPicker label="Highlight" defaultValue="#ef4444" defaultColor="#64748b" />
    <ColorPicker label="Brand" value={brand}
      onChange={setPreview}
      onCancel={() => setPreview(brand)}
      onCommit={color => { setBrand(color); setPreview(color) }}
      presets={[{ name: 'Indigo', color: '#6366f1' }]}
      renderTrigger={color => <span>Brand {color}</span>}
      renderPreview={color => <span style={{ backgroundColor: color }} className="block size-5 rounded border" />} />
    <output>{preview}</output>
    <ColorPicker label="Overlay" alpha defaultValue="#00000080" presets={[]} />
    <ColorPicker label="Unavailable" disabled />
    <ColorPicker label="Reference" value={brand} readOnly />
  </>
}
```

With `value`, the parent owns the committed value. A new value replaces an
open draft. Without it, Apply updates internal state initialized from
`defaultValue` or `defaultColor` (gray by default). Reset edits only the draft.
`onChange` reports valid draft edits, `onCommit` reports Apply, and `onCancel`
reports dismissal without Apply. `invalid` marks the trigger and blocks Apply.
`defaultOpen` opens on mount. Supply noninteractive trigger contents.
The preview renderer also receives temporary colors inside the editor.

HEX accepts three or six digits with an optional #. RGB, HSL and HSB use
React Aria channel fields. The optional alpha slider preserves transparency
separately from HEX input. Callbacks return lowercase #rrggbb or #rrggbbaa
with alpha enabled. Omit `presets` for twelve named colors or pass an empty
array to hide the palette.
