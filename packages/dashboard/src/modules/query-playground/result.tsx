import { Icon } from '../../components/ui/icon.js'
import { icons } from '../../components/icons.js'
import { cn as clx } from 'cn'
import { Button } from '../../components/ui/button.js'
import { Button as IconButton } from '../../components/ui/button.js'
import { Tooltip } from "../../components/ui/tooltip.js"
import { Text } from '../../components/ui/typography.js'
import { Empty, EmptyHeader, EmptyTitle } from '../../components/ui/empty.js'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useDashboardToast } from '../../components/dashboard-toast.js'
import { message } from '../../i18n/errors.js'
import { WordWrap, queryPanelHeader } from './workspace-controls.js'

const row = 'group/query-json relative flex min-h-6 items-start gap-1.5 rounded-sm hover:bg-foreground/5'

export interface QueryExecution {
  readonly status: number
  readonly durationMs: number
  readonly sizeBytes: number
  readonly response: unknown
  readonly completedAt: number
}

interface ResultState extends QueryExecution {
  statusText: string
  view?: { page: number; raw: boolean }
  expanded: Set<string>
  scroll: { top: number; left: number }
}
type Row = { path: string; key?: string | undefined; value: unknown; depth: number }

export function QueryResult({ execution, wrapped, onWrap, emptyLabel }: {
  execution?: ResultState; wrapped: boolean; onWrap(wrapped: boolean): void; emptyLabel: string
}) {
  const { t } = useTranslation('dashboard')
  const [, render] = useState(0)
  const [page, setPage] = useState(execution?.view?.page ?? 0)
  const [raw, setRaw] = useState(execution?.view?.raw ?? false)
  const scroller = useRef<HTMLDivElement>(null)
  const rawSource = useMemo(() => raw && execution ? JSON.stringify(execution.response, null, 2) : '', [raw, execution])
  useLayoutEffect(() => {
    if (execution && scroller.current) {
      scroller.current.scrollTop = execution.scroll.top
      scroller.current.scrollLeft = execution.scroll.left
    }
  }, [execution])
  const expanded = execution?.expanded
  const rows: Row[] = []
  const expandAll = () => {
    // All branches remain accessible. Rendering stays bounded by the visible row batch.
    if (!expanded) return
    expanded.add('*')
    expanded.add('')
    changePage(0)
    render(value => value + 1)
  }
  const isOpen = (path: string) => expanded?.has('*') ? !expanded.has('!' + path) : expanded?.has(path) ?? false
  function* visible(value: unknown, path = '', depth = 0, key?: string): Generator<Row> {
    yield { path, key, value, depth }
    if (depth >= 64 || !isOpen(path) || value === null || typeof value !== 'object') return
    for (const child in value) {
      if (!Object.hasOwn(value, child)) continue
      yield* visible((value as Record<string, unknown>)[child], path + '/' + child.replace(/~/g, '~0').replace(/\//g, '~1'), depth + 1, child)
    }
  }
  if (!raw && execution) {
    let count = 0
    for (const item of visible(execution.response)) {
      if (count++ < page * 250) continue
      rows.push(item)
      if (rows.length > 250) break
    }
  }
  function changePage(next: number) {
    if (!execution) return
    execution.view = { page: next, raw }
    execution.scroll.top = 0
    if (scroller.current) scroller.current.scrollTop = 0
    setPage(next)
  }
  const rawLabel = t(raw ? 'developer.queryPlayground.results.tree' : 'developer.queryPlayground.results.raw')
  const expandLabel = t('developer.queryPlayground.results.expandAll')
  const collapseLabel = t('developer.queryPlayground.results.collapseAll')
  return <section className="flex h-full min-h-0 min-w-0 flex-col" aria-label={t('developer.queryPlayground.results.result')}>
    <header className={queryPanelHeader}>
      <Text size="small">{t('developer.queryPlayground.results.result')}</Text>
      <div className="flex flex-wrap items-center gap-1.5">
        <WordWrap wrapped={wrapped} onChange={onWrap} />
        {execution && expanded && <>
          {!raw && <>
            <Tooltip content={expandLabel}><IconButton type="button" size="icon-sm" variant="ghost" aria-label={expandLabel}
              onClick={expandAll}><Icon icon={icons.control.selector} /></IconButton></Tooltip>
            <Tooltip content={collapseLabel}><IconButton type="button" size="icon-sm" variant="ghost" aria-label={collapseLabel}
              onClick={() => { expanded.clear(); changePage(0); render(value => value + 1) }}><Icon icon={icons.control.collapse} /></IconButton></Tooltip>
          </>}
          <Tooltip content={rawLabel}><IconButton type="button" size="icon-sm" variant="ghost"
            className={raw ? 'bg-foreground/5 text-foreground' : undefined}
            aria-label={t('developer.queryPlayground.results.raw')} aria-pressed={raw}
            onClick={() => { execution.view = { page, raw: !raw }; setRaw(!raw) }}>{raw ? <Icon icon={icons.content.tree} /> : <Icon icon={icons.content.json} />}</IconButton></Tooltip>
          <CopyValue value={execution.response} all />
        </>}
      </div>
    </header>
    {!execution || !expanded ? <Empty className="min-h-0 flex-1 rounded-none border-0 bg-muted/60 p-4" role="status">
      <EmptyHeader><EmptyTitle className="text-sm text-muted-foreground">{emptyLabel}</EmptyTitle></EmptyHeader>
    </Empty> : <div ref={scroller} onScroll={event => { execution.scroll.top = event.currentTarget.scrollTop; execution.scroll.left = event.currentTarget.scrollLeft }}
      className="min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain bg-muted/60 px-4 py-3 font-['Roboto_Mono',monospace] text-[13px] leading-6" dir="ltr">
      {raw ? <pre className={wrapped ? 'whitespace-pre-wrap wrap-anywhere' : 'w-max'}>{rawSource}</pre>
        : <div className={wrapped ? 'min-w-0 whitespace-pre-wrap wrap-anywhere' : 'w-max min-w-full whitespace-pre'}>
        {rows.slice(0, 250).map(item => {
          const object = item.value !== null && typeof item.value === 'object'
          const array = Array.isArray(item.value)
          const count = object ? (array ? (item.value as unknown[]).length : Object.keys(item.value!).length) : 0
          const open = isOpen(item.path)
          const key = item.key === undefined ? '' : JSON.stringify(item.key) + ': '
          const summary = array ? t('developer.queryPlayground.results.items', { count }) : t('developer.queryPlayground.results.keys', { count })
          const valueColor = item.value === null ? 'text-muted-foreground' : typeof item.value === 'string'
            ? 'text-success' : typeof item.value === 'boolean' ? 'text-link' : 'text-warning'
          const brackets = array ? ['[', ']'] : ['{', '}']
          const indent = item.depth * 16
          return <div key={item.path} className={clx(row, wrapped && 'min-w-0')} style={{ paddingInlineStart: wrapped ? Math.min(indent, 64) : indent }}>
            {object && count > 0 && item.depth < 64 ? <button type="button" aria-expanded={open}
              className="flex min-w-0 items-start gap-1 rounded-sm text-start focus-visible:outline-2 focus-visible:outline-ring"
              onClick={() => {
                const name = expanded.has('*') ? '!' + item.path : item.path
                if (expanded.has(name)) expanded.delete(name)
                else if (expanded.size < 4096) expanded.add(name)
                if (rows.length <= 1 && page > 0) changePage(page - 1)
                render(value => value + 1)
              }}>
              <Icon icon={icons.control.caretDown} className={clx('mt-1 text-muted-foreground', !open && '-rotate-90')} />
              <span className="min-w-0">{key}
                {brackets[0]}{open ? ' ' : '…'}{brackets[1]} <span className="text-muted-foreground">· {summary}</span>
              </span>
            </button> : <span className="min-w-0 ps-5">{key}
              {object ? <>{brackets.join('')} <span className="text-muted-foreground">· {summary}</span></>
                : <span className={valueColor}>{JSON.stringify(item.value)}</span>}
            </span>}
            {item.path && <CopyValue value={item.value} {...(item.key !== undefined ? { name: item.key } : {})} />}
          </div>
        })}
        <div className="mt-2 flex gap-2">
          {page > 0 && <Button size="sm" variant="secondary" onClick={() => changePage(page - 1)}><Icon icon={icons.control.left} />{t('developer.queryPlayground.results.previousRows')}</Button>}
          {rows.length > 250 && <Button size="sm" variant="secondary" onClick={() => changePage(page + 1)}><Icon icon={icons.control.right} />{t('developer.queryPlayground.results.moreRows')}</Button>}
        </div>
      </div>}
    </div>}
  </section>
}

function CopyValue({ value, name, all = false }: { value: unknown; name?: string; all?: boolean }) {
  const { t } = useTranslation('dashboard')
  const toast = useDashboardToast()
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const reset = setTimeout(() => setCopied(false), 1200)
    return () => clearTimeout(reset)
  }, [copied])
  const label = all ? t('developer.queryPlayground.results.copyResponse')
    : name === undefined ? t('developer.queryPlayground.results.copyValue')
      : t('developer.queryPlayground.results.copyNamedValue', { name })
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(!all && typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? '')
      setCopied(true)

    } catch {
      setCopied(false)
      toast.error(message('developer.queryPlayground.copyFailed'))
    }
  }
  const icon = copied ? <Icon icon={icons.control.selected} /> : <Icon icon={icons.action.copy} />
  const copiedLabel = t('developer.queryPlayground.copied')
  return <>
    {all ? <Tooltip content={copied ? copiedLabel : label}>
      <IconButton type="button" size="icon-sm" variant="ghost" aria-label={label} onClick={() => void copy()}>{icon}</IconButton>
    </Tooltip> : <IconButton type="button" size="icon-sm" variant="ghost" aria-label={label} title={copied ? copiedLabel : label}
      className="mt-0.5 size-5 shrink-0 p-0 text-muted-foreground hover:text-foreground [@media(hover:hover)]:opacity-0 group-hover/query-json:opacity-100 focus-visible:opacity-100"
      onClick={() => void copy()}>{icon}</IconButton>}
    <span role="status" className="sr-only">{copied ? copiedLabel : ''}</span>
  </>
}
