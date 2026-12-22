import { useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, Text } from 'aonida/ui'
import { equalContent } from 'aonida/contracts/dashboard'
import type { DashboardModel } from 'aonida/contracts/dashboard'
import { RevisionChangeList } from './revision-review.js'
import type { RevisionChange } from './revision-comparison.js'

export default function ComparisonFields({ model, changes, ...presentation }: Parameters<typeof RevisionChangeList>[0] & { model: DashboardModel }) {
  const { t } = useTranslation('dashboard')
  const [index, setIndex] = useState(-1)
  const root = useRef<HTMLDivElement>(null)
  const groups = useMemo(() => {
    const sections = new Map<string, RevisionChange[]>()
    for (const change of changes) {
      const key = JSON.stringify([change.scope, ...change.path.slice(0, -1)])
      const group = sections.get(key) ?? []
      group.push(change)
      sections.set(key, group)
    }
    return [...sections].map(([key, entries]) => {
      let fields = model.fields
      const label = entries[0]!.path.slice(0, -1).map(name => {
        const field = fields.find(item => item.name === name)
        fields = field?.fields ?? []
        return field?.label ?? name
      }).join(' / ')
      return { key, entries, label }
    })
  }, [model, changes])
  const count = changes.filter(item => !equalContent(item.before, item.after)).length
  function move(direction: number) {
    const items = root.current?.querySelectorAll<HTMLElement>('[data-revision-change="true"]')
    if (!items?.length) return
    const next = index < 0 && direction < 0 ? items.length - 1 : (index + direction + items.length) % items.length
    const target = items[next]!
    const section = target.closest('details')
    if (section) section.open = true
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'center' })
    setIndex(next)
  }
  return <div ref={root}>
    {count > 0 && <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 bg-ui-bg-base py-2">
      <Button type="button" size="sm" variant="secondary" onClick={() => move(-1)}>{t('editor.document.previousChange')}</Button>
      <Text size="small" role="status">{index < 0 ? t('editor.document.comparisonChanges', { count }) : (index + 1) + ' / ' + count}</Text>
      <Button type="button" size="sm" variant="secondary" onClick={() => move(1)}>{t('editor.document.nextChange')}</Button>
    </div>}
    {groups.map(({ key, entries, label }) => label
      ? <details key={key} open className="border-t border-ui-border-base py-2">
          <summary className="cursor-pointer text-sm font-medium">{label}</summary>
          <RevisionChangeList changes={entries} {...presentation} />
        </details>
      : <RevisionChangeList key={key} changes={entries} {...presentation} />)}
  </div>
}
