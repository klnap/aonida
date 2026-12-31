import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ActiveTarget, InspectorSources, Selection } from './dashboard-inspector.js'
import { inspectorDeclaration } from './inspector-declaration.js'
import type { DashboardPlanMetadata } from './plan.js'
import { dashboardPlanTarget, dashboardPlanTargetInventory, targetKind } from './plan-targets.js'

export default function InspectorPanel({ plan, active, selected, select, close, extensions = [], enabled = [], runtime }: InspectorSources & {
  plan: DashboardPlanMetadata
  active: readonly ActiveTarget[]
  selected: Selection
  select: (value: Selection) => void
  close: () => void
}) {
  const { t } = useTranslation('dashboard')
  const panel = useRef<HTMLElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const [query, filter] = useState('')
  const [picking, pick] = useState(false)
  const [notice, notify] = useState('')
  useEffect(() => { search.current?.focus() }, [])
  useEffect(() => {
    const controller = new AbortController()
    const options = { capture: true, signal: controller.signal }
    window.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (picking) pick(false)
      else close()
    }, options)
    if (picking) {
      const intercept = (event: MouseEvent) => {
        if (!(event.target instanceof Element) || panel.current?.contains(event.target)) return
        const element = event.target.closest<HTMLElement>('[data-inspector-key]')
        const point = active.find(item => item.key === element?.dataset.inspectorKey)
        if (!point) return
        event.preventDefault()
        event.stopImmediatePropagation()
        if (event.type !== 'click') return
        select({ target: point.target, key: point.key })
        filter('')
        pick(false)
        search.current?.focus()
      }
      for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click'] as const)
        window.addEventListener(type, intercept, options)
    }
    return () => controller.abort()
  }, [active, picking, close, select])

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value)
      notify(t('extensionInspector.copied'))
    } catch { notify(t('extensionInspector.failed')) }
  }

  const targets = new Set([...dashboardPlanTargetInventory.map(item => item.id), ...plan.zones, ...active.map(point => point.target)])
  const owners = new Set(enabled.map(item => item.id))
  const declarations = extensions.flatMap(extension => [
    ...(extension.widgets ?? []).map(widget => ({ target: widget.zone, owner: extension.id, id: widget.id })),
    ...(extension.plan ?? []).map(entry => ({ target: entry.target, owner: extension.id, id: entry.id })),
  ])
  for (const entry of declarations) targets.add(entry.target)
  const pointsByTarget = new Map<string, ActiveTarget[]>()
  for (const point of active) {
    const points = pointsByTarget.get(point.target)
    if (points) points.push(point)
    else pointsByTarget.set(point.target, [point])
  }
  const current = selected?.target
  const activePoints = pointsByTarget.get(current ?? '') ?? []
  const points = activePoints.filter(point => !selected?.key || point.key === selected.key)
  const descriptor = current && dashboardPlanTarget(current)
  const disabled = declarations.filter(entry => entry.target === current).flatMap(entry => {
    const zoneOwner = entry.target.startsWith('module.') && entry.target.split('.')[1]
    const owner = zoneOwner && !owners.has(zoneOwner) ? zoneOwner : !owners.has(entry.owner) && entry.owner
    return owner ? [{ identity: entry.owner + '.' + entry.id, owner }] : []
  })
  return <aside ref={panel} role="dialog" aria-label={t('extensionInspector.title')}
    className="fixed inset-y-3 right-3 z-[10001] flex w-[min(28rem,calc(100vw-1.5rem))] flex-col gap-3 overflow-auto rounded-lg border border-ui-border-base bg-ui-bg-base p-4 text-sm text-ui-fg-base shadow-2xl">
    <header className="flex items-center justify-between gap-2">
      <h2 className="font-semibold">{t('extensionInspector.title')}</h2>
      <button type="button" aria-pressed={picking} onClick={() => pick(!picking)}>{t(picking ? 'extensionInspector.cancel' : 'extensionInspector.pick')}</button>
      <button type="button" onClick={close} aria-label={t('extensionInspector.close')}>{t('common.actions.close')}</button>
    </header>
    <input ref={search} type="search" aria-label={t('extensionInspector.search')} placeholder={t('extensionInspector.search')}
      value={query} onChange={event => filter(event.target.value)} />
    <div role="status">{notice}</div>
    {current && <section className="space-y-2 wrap-anywhere">
      <h3 className="font-mono">{current}</h3>
      <p>{t('extensionInspector.operations')} · {descriptor ? descriptor.operations.join(', ') : 'zone, configure, wrap, replace, remove, move'}</p>
      <button type="button" onClick={() => void copy(inspectorDeclaration(current, points.length === 1 ? {
        ...(points[0]?.model && { model: points[0].model }),
        ...(points[0]?.view && { view: points[0].view }),
        ...(points[0]?.field && { field: points[0].field }),
      } : {}))}>{t('extensionInspector.declaration')}</button>
      {disabled.map(item => <p key={item.identity}>{item.identity} · {t('extensionInspector.disabled', { owner: item.owner })}</p>)}
      {!points.length && <p>{t('extensionInspector.absent')}</p>}
      {activePoints.length > 1 && <ul>
        {activePoints.map(point => <li key={point.key}>
          <button type="button" aria-pressed={selected?.key === point.key}
            onClick={() => select({ target: point.target, key: point.key })}>
            {[point.model, point.view, point.field].filter(Boolean).join(' · ') || point.target}
          </button>
        </li>)}
      </ul>}
      {points.map(point => <div key={point.key}>
        <p>{[point.model, point.view, point.field].filter(Boolean).join(' · ')}</p>
        {!point.host && <p>{t('extensionInspector.composite')}</p>}
        {point.field && <button type="button" onClick={() => void copy(point.field!)}>{t('extensionInspector.path')}</button>}
        <ol className="list-inside list-decimal">
          {point.entries.map(entry => <li key={entry.identity}>{entry.identity} · {t('extensionInspector.eligible')}</li>)}
        </ol>
        {(plan.byTarget.get(current) ?? []).filter(entry => !point.entries.some(item => item.identity === entry.identity)).map(entry => {
          const mismatch = (['model', 'view', 'field'] as const).find(key => {
            const values = entry[`${key}s`]
            if (!values?.length) return false
            if (key === 'field') {
              const fields = [point.field, point.schemaField].filter((value): value is string => Boolean(value))
              return fields.length > 0 && !fields.some(value => values.includes(value))
            }
            const value = point[key]
            return value !== undefined && !values.includes(value)
          })
          const actual = mismatch === 'field'
            ? [point.field, point.schemaField].filter((value): value is string => Boolean(value)).join(' / ')
            : mismatch ? point[mismatch] : undefined
          return <p key={entry.identity}>{entry.identity} · {mismatch
            ? t('extensionInspector.mismatch', {
              filter: mismatch,
              expected: entry[`${mismatch}s`]?.join(', '),
              actual: actual || t('common.actions.blank'),
            })
            : t('extensionInspector.unavailable')}</p>
        })}
      </div>)}
      {(plan.byTarget.get(current) ?? []).map(entry => <p key={entry.identity}>
        {entry.identity} · {entry.operation} · {entry.target}{entry.to && ' → ' + entry.to}
        {[entry.models, entry.views, entry.fields].map(values => values?.join(', ')).filter(Boolean).join(' · ')}
      </p>)}
    </section>}
    {runtime}
    <h3>{t('extensionInspector.targets')}</h3>
    <ul className="space-y-1">
      {[...targets].sort().map(target => {
        const entries = plan.byTarget.get(target) ?? []
        const scopes = pointsByTarget.get(target)?.flatMap(point => [point.model, point.view, point.field, point.schemaField]) ?? []
        const terms = [target, ...scopes, ...declarations.filter(item => item.target === target).map(item => item.owner + '.' + item.id), ...entries.flatMap(entry => [entry.identity, entry.operation, entry.models, entry.fields, entry.views])]
        if (!terms.join(' ').toLowerCase().includes(query.trim().toLowerCase())) return null
        const owners = [...new Set(entries.map(entry => entry.owner))]
        return <li key={target} className="flex items-center gap-2 rounded px-2 py-1 hover:bg-ui-bg-subtle">
          <button type="button" aria-label={target} aria-pressed={current === target} className="min-w-0 flex-1 truncate text-left font-mono"
            onClick={() => select({ target })}>
            {target} <span className="font-sans text-ui-fg-subtle">({targetKind(target)} · {owners.join(', ') || dashboardPlanTarget(target)?.owner})</span>
          </button>
          <button type="button" aria-label={t('extensionInspector.copyTarget', { target })} onClick={() => void copy(target)}>{t('extensionInspector.copy')}</button>
        </li>
      })}
    </ul>
  </aside>
}
