# Dashboard UI primitives

Import public components from `aonida/ui`. They use the Dashboard's existing neutral design tokens and Base UI interaction primitives. Existing component subpaths remain supported.

## Tabs

Use `Tabs` for a short named set of panels.

```tsx
<Tabs default="general">
  <Tabs.Tab name="general" label="General"><GeneralFields /></Tabs.Tab>
  <Tabs.Tab name="seo" label="SEO"><SeoFields /></Tabs.Tab>
</Tabs>
```

Set `value` and `onChange` for controlled state. `onChange` receives the selected name as a string. `disabled` on `Tabs.Tab` disables that tab.

For advanced composition, use a list and matching panel values. Keep named shorthand panels as direct children and use unique names. Existing `Tabs.Root`, `Tabs.Trigger`, `Tabs.Content` and `onValueChange` remain available.

```tsx
<Tabs value={tab} onChange={setTab}>
  <Tabs.List aria-label="Article">
    <Tabs.Tab value="general">General</Tabs.Tab>
    <Tabs.Tab value="seo">SEO</Tabs.Tab>
  </Tabs.List>
  <Tabs.Panel value="general"><GeneralFields /></Tabs.Panel>
  <Tabs.Panel value="seo"><SeoFields /></Tabs.Panel>
</Tabs>
```

`activationMode="automatic"` activates a tab while arrow-key focus moves. Manual activation is the default.

The implementation uses Base UI's keyboard and focus behavior and Aonida's existing Tailwind styling. React Aria Components remain available for advanced collections elsewhere in the Dashboard.

## Composing controls

Use `Button`, `Input`, `Textarea`, `Select`, `Checkbox`, `RadioGroup` and `Switch` with visible labels. Use `loading` on a pending button, `readOnly` for text that can still be selected and `aria-invalid` together with a linked error description for invalid input. Native text inputs retain DOM change events.

`Dialog`, `AlertDialog`, `Dropdown`, `Popover`, `Tooltip`, `Tabs` and `Accordion` reuse the existing focus and keyboard mechanisms. `Dropdown` is also available as `DropdownMenu`. Pair `Card` with `CardHeader`, `CardTitle` and `CardContent`. `Badge`, `Table`, `Separator`, `Skeleton`, `Spinner` and `Avatar` use the same semantic theme.

## Dialogs and nested controls

Use the trigger's `render` prop to compose one button. A select or menu inside the dialog owns its open popup. Escape dismisses that popup first and returns focus to its trigger. The next Escape dismisses the dialog. When a successful action removes the original trigger, use `finalFocus` to return focus to a surviving control.

```tsx
import { Button, Dialog, Select } from 'aonida/ui'

<Dialog>
  <Dialog.Trigger render={<Button />}>Edit status</Dialog.Trigger>
  <Dialog.Content>
    <Dialog.Title>Publication</Dialog.Title>
    <Select value={status} onValueChange={setStatus}>
      <Select.Trigger aria-label="Status"><Select.Value /></Select.Trigger>
      <Select.Content>
        <Select.Item value="draft">Draft</Select.Item>
        <Select.Item value="public">Public</Select.Item>
      </Select.Content>
    </Select>
    <Dialog.Close>Done</Dialog.Close>
  </Dialog.Content>
</Dialog>
```

| Control | Interaction owner | Application responsibility |
| --- | --- | --- |
| Button and IconButton | Base UI Button | Set the form action type and an accessible name. Use loading while a submission is pending. |
| Field and Input | Native label and input | Match htmlFor to id and link description and error IDs with aria-describedby. Keep the entered value on rejection. |
| Select and Combobox | Base UI selection primitives | Choose controlled or uncontrolled state. Handle selection once on the root. |
| Tabs | Base UI Tabs | Use manual activation for expensive panels. Horizontal arrows move focus and vertical arrows remain available for scrolling. |
| DropdownMenu, Dialog and Popover | Base UI popup primitives | Supply an accessible name and avoid duplicate dismissal handlers. |
| Table | Native table elements | Provide headings and name any actions in cells. |
| Color editor | React Aria Components | Keep keyboard and pointer handling in the editor. |
| Date input | Native date control through Input | Link a label and pass the calendar value in ISO date format. |
