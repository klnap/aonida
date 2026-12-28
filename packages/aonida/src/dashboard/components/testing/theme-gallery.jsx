import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import { DashboardBrandingProvider, useDashboardBranding, useDashboardTheme } from '../../layouts/branding.js'
import { Button } from '../ui/button.js'
import { Input } from '../ui/input.js'
import { DropdownMenu } from '../ui/dropdown-menu.js'

function Gallery() {
  const { name, logo } = useDashboardBranding()
  const { mode, setMode } = useDashboardTheme()
  const [selected, select] = useState(true)
  return <section aria-label={name} className="grid gap-4 bg-ui-bg-base p-6 text-ui-fg-base">
    <h2>{logo}</h2>
    <label>Article title
      <Input aria-invalid="true" aria-describedby={name + '-error'} className="shadow-borders-error" />
    </label>
    <p id={name + '-error'} className="text-ui-fg-error">Error: enter a title before publishing.</p>
    <label>Identifier<Input readOnly value="article-17" className="shadow-borders-base" /></label>
    <button className="rounded-md border border-ui-border-base p-3 text-left shadow-borders-base focus-visible:shadow-borders-focus"
      aria-pressed={selected} onClick={() => select(!selected)}>
      {selected ? '✓ Selected' : 'Select'} — Jahresabschluss und Finanzberichterstattung
    </button>
    <div className="flex flex-wrap gap-3">
      <Button>Publish</Button>
      <Button variant="link" onClick={() => setMode(mode === "light" ? "dark" : "light")}>Switch mode</Button>
      <Button variant="destructive">Delete</Button>
      <Button loading>Saving</Button>
      <Button disabled>Archive</Button>
    </div>
    <p role="status">Warning: the published version will change.</p>
    <DropdownMenu open modal={false}>
      <DropdownMenu.Trigger>More actions</DropdownMenu.Trigger>
      <DropdownMenu.Content initialFocus={false} finalFocus={false} aria-label={name + ' actions'}>
        <DropdownMenu.Item>Duplicate</DropdownMenu.Item>
      </DropdownMenu.Content>
    </DropdownMenu>
  </section>
}

for (const [name, mode, accent] of [['North', 'light', '#1642a5'], ['South', 'dark', '#b6f1ce']]) {
  const root = document.createElement('div')
  root.id = name
  document.querySelector('main').append(root)
  createRoot(root).render(
    <DashboardBrandingProvider storageKey={name} branding={{ name, theme: { mode, accent, storageKey: name } }}>
      <Gallery />
    </DashboardBrandingProvider>,
  )
}
