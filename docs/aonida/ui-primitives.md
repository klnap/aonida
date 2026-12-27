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
