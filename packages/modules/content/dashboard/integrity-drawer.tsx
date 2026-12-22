import { Icon, StatusBadge, Button, Select, Tabs, Heading, Text, Drawer } from 'aonida/ui'
import { icons } from 'aonida/dashboard/components/icons.js'
import { dashboardMediaId, dashboardRoutes } from 'aonida/dashboard/navigation/dashboard-routes.js'
import { fieldIssueMessage } from 'aonida/dashboard/i18n/errors.js'
import { useTranslation } from 'react-i18next'
import { lazy, Suspense, useState } from 'react'
import type { ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import type { IntegrityIssue, ImpactInput, ImpactResult } from '@aonida/modules/browser'
import type { DashboardClient } from 'aonida/dashboard/api/client.js'
import type { DashboardModel } from 'aonida/contracts/dashboard'
import { InlineError } from 'aonida/dashboard/components/dashboard-states.js'

const DependencyGraph = lazy(() => import('./dependency-graph.js'))

export type IntegrityView = 'readiness' | 'dependencies' | 'quality'


export function integrityFieldKey(issue: Pick<IntegrityIssue, 'field' | 'scope' | 'locale'>): string | undefined {
  const segments = Array.from(issue.field.replace(/\{[^}]*\}/g, '').matchAll(/\[([^\]]+)\]|([^.[\]]+)/g), ([token, row, field]) =>
    row && /^(?:itm|blk)_[0-9a-hjkmnp-tv-z]{26}$/.test(row) ? `@${row}` : row ?? field ?? token)
  return segments.length ? JSON.stringify([issue.scope === 'localized' ? issue.locale ?? null : null, ...segments]) : undefined
}

export function IntegrityIssues({ issues, goToField, renderAction }: {
  issues: readonly IntegrityIssue[]
  goToField?: ((issue: IntegrityIssue) => void) | undefined
  renderAction?: ((issue: IntegrityIssue) => ReactNode) | undefined
}) {
  const { t } = useTranslation('dashboard')
  if (!issues.length) return null
  return <ul className="divide-y divide-ui-border-base">
    {issues.map((issue, index) => <li key={JSON.stringify([issue.field, issue.locale, issue.code, index])} className="grid gap-1 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge color={issue.severity === 'blocking' ? 'red' : issue.severity === 'info' ? 'grey' : 'orange'}>{t(issue.severity === 'blocking' ? 'integrity.blocking' : issue.severity === 'info' ? 'integrity.info' : 'integrity.warning')}</StatusBadge>
        <Text size="xsmall" className="wrap-anywhere text-ui-fg-subtle">{[issue.field, issue.locale ?? t(issue.scope === 'shared' ? 'common.status.shared' : 'integrity.translation')].filter(Boolean).join(' · ')}</Text>
      </div>
      <Text size="small">{
        issue.ruleId === 'health.oldDraft' ? t('integrity.health.oldDraft') :
        issue.ruleId === 'health.failed' ? t('integrity.health.failed') :
        issue.ruleId === 'health.conflict' ? t('integrity.health.conflict') :
        issue.ruleId === 'health.outdated' ? t('integrity.health.outdated') : fieldIssueMessage(t, issue)}</Text>
      {renderAction?.(issue)}
      {goToField && integrityFieldKey(issue) && <Button type="button" className="justify-self-start" size="sm" variant="ghost" onClick={() => goToField(issue)}><Icon icon={icons.action.move} />{t('editor.document.outline.jump')}</Button>}
    </li>)}
  </ul>
}

const impactColors = { ready: 'green', warnings: 'orange', blocked: 'red', unavailable: 'grey' } as const

export function ImpactStatus({ status, publication = false }: { status: ImpactResult['status']; publication?: boolean }) {
  const { t } = useTranslation('dashboard')
  const label = status === 'unavailable' ? t('integrity.cannotEvaluate')
    : publication && status === 'ready' ? t('integrity.ready')
    : publication && status === 'warnings' ? t('integrity.warningsOnly')
    : publication && status === 'blocked' ? t('integrity.blocked')
    : t(`integrity.impactStatus.${status}`)
  return <StatusBadge color={impactColors[status]}>{label}</StatusBadge>
}

export function IntegrityDrawer({ view, client, model, models, id, version, locale, locales, allLocales, stage, writable, workspace, onClose, goToField, onRelated, onAfterClose }: {
  view: IntegrityView
  client: DashboardClient
  model: DashboardModel
  models: readonly DashboardModel[]
  id: string
  version?: number | undefined
  locale?: string | undefined
  locales: readonly string[]
  workspace?: import('@aonida/modules/browser').LocalizationWorkspace | undefined
  allLocales: boolean
  stage: 'draft' | 'published'
  writable: boolean
  onClose(): void
  goToField(issue: IntegrityIssue): void
  onRelated?: ((kind: 'peek' | 'edit', model: string, id: string, locale?: string) => void) | undefined
  onAfterClose?(event: Event): void
}) {
  const { t } = useTranslation('dashboard')
  const [direction, setDirection] = useState<'incoming' | 'outgoing'>('outgoing')
  const [dependencyStage, setDependencyStage] = useState(stage)
  const [page, setPage] = useState(1)
  const [unavailableOnly, setUnavailableOnly] = useState(false)
  const [severity, setSeverity] = useState('all')
  const [qualityScope, setQualityScope] = useState('all')
  const [publicationLocale, setPublicationLocale] = useState(allLocales ? 'all' : locale ?? '')
  const selected = allLocales ? undefined : locale
  const operation = publicationLocale === 'all' && model.localization !== 'none' ? 'publish-all' : 'publish'
  const targetLocale = publicationLocale && publicationLocale !== 'all' ? publicationLocale : undefined
  const variant = workspace?.locales.find(item => item.locale === targetLocale)
  const includeShared = Boolean(workspace?.hasSharedChanges && (operation === 'publish-all' || variant?.hasLocalizedChanges === false))
  const impact: ImpactInput = { model: model.id, id, operation, includeShared, ...(targetLocale ? { locale: targetLocale } : {}) }
  const readiness = useQuery({ queryKey: ['dashboard', 'integrity', model.id, id, 'impact', impact, version], enabled: view === 'readiness',
    queryFn: ({ signal }) => client.previewImpact(impact, signal) })
  const quality = useQuery({ queryKey: ['dashboard', 'integrity', model.id, id, 'quality', stage, selected, version], enabled: view === 'quality',
    queryFn: ({ signal }) => client.inspectQuality(model.id, id, { stage, locale: selected, workspace: allLocales ? 'all' : undefined }, signal) })
  const [trail, setTrail] = useState<{ model: string; id: string; locale?: string | undefined; page: number; direction: typeof direction }[]>([])
  const [graph, setGraph] = useState(false)
  const [filter, setFilter] = useState('')
  const [active, setActive] = useState('')
  const focus = trail.at(-1) ?? { model: model.id, id, locale: selected }
  const root = focus.model + '/' + focus.id
  function navigate(length: number) {
    const parent = trail[length]
    setTrail(trail.slice(0, length))
    setPage(parent?.page ?? 1)
    if (parent) setDirection(parent.direction)
    setActive('')
    setFilter('')
  }
  const dependencies = useQuery({ queryKey: ['dashboard', 'integrity', focus.model, focus.id, direction, dependencyStage, focus.locale, page, version], enabled: view === 'dependencies',
    queryFn: ({ signal }) => client.inspectDependencies(focus.model, focus.id, { stage: dependencyStage, locale: focus.locale, direction, page }, signal) })
  const matches = (dependencies.isSuccess ? dependencies.data.entries : []).filter(entry =>
    (!unavailableOnly || direction === 'incoming' || entry.available === false) &&
    filter.toLocaleLowerCase().split(/\s+/).every(word => [entry.sourceTitle, entry.targetTitle, entry.sourceModel, entry.model, entry.path, entry.locale, entry.kind]
      .some(value => value?.toLocaleLowerCase().includes(word))))
  const visibleDependencies = matches.filter(entry => !graph || !active || active === (direction === 'incoming' ? entry.sourceModel + '/' + entry.sourceId : entry.model + '/' + entry.id))
  const result = view === 'readiness' ? readiness : view === 'dependencies' ? dependencies : quality
  const title = view === 'readiness' ? t('integrity.readiness') : view === 'dependencies' ? t('integrity.dependencies') : t('integrity.quality')
  const issues = (view === 'readiness' ? readiness.data?.issues : quality.data?.issues) ?? []
  const visibleIssues = issues.filter(issue => (severity === 'all' || issue.severity === severity) &&
    (qualityScope === 'all' || (issue.locale ?? 'shared') === qualityScope))
  return <Drawer open onOpenChange={open => { if (!open) onClose() }}>
    <Drawer.Content onCloseAutoFocus={onAfterClose}>
      <Drawer.Header><Drawer.Title>{title}</Drawer.Title></Drawer.Header>
      <Drawer.Body className="min-h-0">
        <Drawer.Description className="mb-4">
          {view === 'readiness' ? t('integrity.readinessHelp') : view === 'quality' ? t('integrity.qualityHelp') : t('integrity.dependenciesHelp')}
        </Drawer.Description>
        {result.isPending ? <Text size="small" role="status">{t('integrity.evaluating')}</Text> : result.isError ? <div className="grid gap-3">
          <InlineError error={result.error} retrying={result.isFetching} retry={() => void result.refetch()} />
        </div> : null}
        {view === 'readiness' && model.localization !== 'none' && <div className="mb-3">
          <Select value={publicationLocale} onValueChange={setPublicationLocale}>
            <Select.Trigger aria-label={t('integrity.publicationScope')}><Select.Value /></Select.Trigger><Select.Content>
              <Select.Item value="all">{t('localization.allLocales')}</Select.Item>
              {locales.map(code => <Select.Item key={code} value={code}>{code}</Select.Item>)}
            </Select.Content></Select>
        </div>}
        {view === 'readiness' && readiness.isSuccess && <div className="grid justify-items-start gap-2">
          {writable ? <ImpactStatus status={readiness.data.status} publication />
            : <StatusBadge color="grey">{t('integrity.publishingDisabled')}</StatusBadge>}
          {readiness.data.locales.length > 0 && <Text size="small">{t('integrity.affectedLocales', { locales: readiness.data.locales.join(', ') })}</Text>}
          {readiness.data.sharedImpact && <Text size="small">{t('integrity.sharedImpact')}</Text>}
        </div>}
        {view === 'quality' && <div className="mb-2 flex flex-wrap gap-2">
          <Select value={severity} onValueChange={setSeverity}>
            <Select.Trigger aria-label={t('integrity.severity')}><Select.Value /></Select.Trigger>
            <Select.Content>
              <Select.Item value="all">{t('integrity.allIssues')}</Select.Item>
              <Select.Item value="blocking">{t('integrity.blocking')}</Select.Item>
              <Select.Item value="warning">{t('integrity.warnings')}</Select.Item>
              <Select.Item value="info">{t('integrity.info')}</Select.Item>
            </Select.Content>
          </Select>
          {model.localization !== 'none' && <Select value={qualityScope} onValueChange={setQualityScope}>
            <Select.Trigger aria-label={t('integrity.scope')}><Select.Value /></Select.Trigger>
            <Select.Content>
              <Select.Item value="all">{t('editor.document.allScopes')}</Select.Item>
              <Select.Item value="shared">{t('common.status.shared')}</Select.Item>
              {(allLocales ? locales : selected ? [selected] : []).map(code => <Select.Item key={code} value={code}>{code}</Select.Item>)}
            </Select.Content>
          </Select>}
        </div>}
        {view !== 'dependencies' && result.isSuccess && <>
          <IntegrityIssues issues={visibleIssues} goToField={goToField} />
          {!visibleIssues.length && (view === 'quality' || readiness.data?.status === 'ready') && <Text size="small" className="text-ui-fg-subtle">
            {t(issues.length ? 'integrity.noMatchingIssues' : 'integrity.noIssues')}
          </Text>}
        </>}
        {view === 'dependencies' && <div className="grid gap-3">
          <div className="flex flex-wrap gap-2">
            <Tabs value={direction} activationMode="manual" onValueChange={value => {
              if (value !== 'incoming' && value !== 'outgoing') return
              setActive(''); setDirection(value)
              setPage(1)
            }}>
              <Tabs.List aria-label={t('integrity.direction')}>
                <Tabs.Trigger value="outgoing">{t('integrity.references')}</Tabs.Trigger>
                <Tabs.Trigger value="incoming">{t('integrity.usedBy')}</Tabs.Trigger>
              </Tabs.List>
            </Tabs>
            {stage === 'draft' && model.publishing && <Select value={dependencyStage} onValueChange={value => { navigate(0); setDependencyStage(value === 'published' ? 'published' : 'draft'); setPage(1) }}>
              <Select.Trigger aria-label={t('integrity.perspective')}><Select.Value /></Select.Trigger><Select.Content>
                <Select.Item value="draft">{t('integrity.working')}</Select.Item><Select.Item value="published">{t('common.status.published')}</Select.Item>
              </Select.Content>
            </Select>}
            {direction === 'outgoing' && <Select value={unavailableOnly ? 'unavailable' : 'all'} onValueChange={value => { setActive(''); setUnavailableOnly(value === 'unavailable') }}>
              <Select.Trigger aria-label={t('integrity.pageAvailability')}><Select.Value /></Select.Trigger><Select.Content>
                <Select.Item value="all">{t('integrity.allOnPage')}</Select.Item><Select.Item value="unavailable">{t('integrity.unavailableOnPage')}</Select.Item>
              </Select.Content>
            </Select>}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="secondary" aria-pressed={graph} onClick={() => { setActive(''); setGraph(!graph) }}>{t(graph ? 'integrity.list' : 'integrity.graph')}</Button>
            {trail.length > 0 && <Button type="button" size="sm" variant="secondary" onClick={() => navigate(trail.length - 1)}>{t('integrity.collapse')}</Button>}
            <Button type="button" size="sm" variant="secondary" onClick={() => { navigate(0); setUnavailableOnly(false); setGraph(false); setPage(1) }}>{t('integrity.resetGraph')}</Button>
          </div>
          <Text size="small" className="break-all">{root}</Text>
          <input type="search" className="rounded-md border border-ui-border-base bg-ui-bg-field p-2 text-sm" aria-label={t('integrity.filterPage')} placeholder={t('integrity.filterPage')} value={filter}
            onChange={event => { setActive(''); setFilter(event.target.value) }} />
          {dependencies.isSuccess && <>
            <Text size="small" role="status">{t('integrity.loaded', { count: matches.length })}</Text>
            {graph && <Suspense fallback={<Text>{t('integrity.evaluating')}</Text>}>
              <DependencyGraph key={root} label={models.find(item => item.id === focus.model)?.label ?? focus.model} root={root} incoming={direction === 'incoming'} entries={matches} active={active} select={setActive} />
            </Suspense>}
            <ul className="divide-y divide-ui-border-base">{visibleDependencies.map((entry, index) => {
              const relatedModel = models.find(candidate => candidate.id === (direction === 'incoming' ? entry.sourceModel : entry.model))
              const relatedId = direction === 'incoming' ? entry.sourceId : entry.id
              const title = direction === 'incoming' ? entry.sourceTitle : entry.targetTitle ?? relatedId
              const perspective = dependencyStage === 'published' && relatedModel?.publishing ? 'published' : 'draft'
              return <li key={JSON.stringify([relatedId, entry.path, entry.locale, index])} className="grid gap-1 py-2">
                <Text size="small" className="break-all">{title}</Text>
                <Text size="small" className="wrap-anywhere text-ui-fg-subtle">{[relatedModel?.label, entry.path, entry.locale ?? t('common.status.shared')].filter(Boolean).join(' · ')}</Text>
                {(entry.available === false || (direction === 'incoming' && entry.sourceTrashed)) && <div>
                  <StatusBadge color="grey">{t(entry.sourceTrashed ? 'trash.inTrash' : 'integrity.unavailable')}</StatusBadge>
                </div>}
                {relatedModel && !entry.sourceTrashed && entry.available !== false && trail.length < 4 &&
                  (relatedModel.id !== model.id || relatedId !== id) && !trail.some(item => item.model === relatedModel.id && item.id === relatedId) &&
                  (dependencyStage !== 'published' || relatedModel.publishing) && <Button type="button" className="justify-self-start" variant="secondary" size="sm"
                    onClick={() => {
                      setTrail([...trail, { model: relatedModel.id, id: relatedId, locale: relatedModel.localization === 'none' ? undefined : entry.locale ?? focus.locale, page, direction }])
                      setActive('')
                      setFilter('')
                      setPage(1)
                    }}>{t('integrity.expand')}</Button>}
                {!trail.length && direction === 'outgoing' && dependencyStage === stage && <Button type="button" className="justify-self-start" variant="ghost" size="sm"
                  onClick={() => goToField({ documentId: id, severity: 'warning', code: 'REFERENCE_UNAVAILABLE', message: '', field: entry.path, scope: entry.scope,
                    ...(entry.locale && entry.scope === 'localized' ? { locale: entry.locale } : {}) })}><Icon icon={icons.action.move} />{t('editor.document.outline.jump')}</Button>}
                {onRelated && dependencyStage === stage && relatedModel && !relatedModel.singleton && !relatedModel.upload &&
                  (direction !== 'incoming' || !entry.sourceTrashed) && entry.available !== false && (stage !== 'published' || relatedModel.publishing) && (relatedModel.id !== model.id || relatedId !== id) && <div className="flex items-center gap-1">
                    <Button type="button" size="sm" variant="ghost" onClick={() => onRelated('peek', relatedModel.id, relatedId, entry.locale ?? focus.locale)}><Icon icon={icons.action.preview} />{t('common.actions.peek')}</Button>
                    {writable && stage === 'draft' && relatedModel.access?.update !== false && <Button type="button" size="sm" variant="ghost"
                      onClick={() => onRelated('edit', relatedModel.id, relatedId, entry.locale ?? focus.locale)}><Icon icon={icons.action.edit} />{t('common.actions.edit')}</Button>}
                  </div>}
                {relatedModel?.upload && !entry.sourceTrashed && entry.available !== false &&
                  <Link to={dashboardRoutes.mediaDetail} params={{ id: dashboardMediaId(relatedModel.id, relatedId) }} onClick={onClose} className="text-sm text-ui-fg-interactive">{t('common.actions.openDocument')}</Link>}
                {relatedModel && !relatedModel.upload && (direction !== 'incoming' || !entry.sourceTrashed) && entry.available !== false && (dependencyStage !== 'published' || relatedModel.publishing) && (relatedModel.singleton
                  ? <Link to={dashboardRoutes.model} params={{ model: relatedModel.id }} search={{ stage: perspective, locale: entry.locale ?? focus.locale }} onClick={onClose} className="text-sm text-ui-fg-interactive">{t('common.actions.openDocument')}</Link>
                  : <Link to={dashboardRoutes.document} params={{ model: relatedModel.id, id: relatedId }} search={{ stage: perspective, locale: entry.locale ?? focus.locale }} onClick={onClose} className="text-sm text-ui-fg-interactive">{t('common.actions.openDocument')}</Link>)}
              </li>
            })}</ul>
            {(!dependencies.data.complete || dependencies.data.unsupported) ? <div className="flex flex-wrap items-center gap-2" role="status">
              <StatusBadge color="orange">{t('integrity.incomplete')}</StatusBadge>
              <Text size="small" className="text-ui-fg-subtle">{t('integrity.incompleteAnalysis')}</Text>
            </div> : !visibleDependencies.length && <Text size="small">{t('integrity.noDependencies')}</Text>}
            {(page > 1 || dependencies.data.hasMore) && <div className="flex items-center justify-between">
              <Button type="button" size="sm" variant="secondary" disabled={page === 1} onClick={() => { setActive(''); setPage(current => current - 1) }}><Icon icon={icons.control.left} />{t('common.actions.previous')}</Button>
              <Text size="small">{t('collections.table.pagination.current', { page })}</Text>
              <Button type="button" size="sm" variant="secondary" disabled={!dependencies.data.hasMore} onClick={() => { setActive(''); setPage(current => current + 1) }}><Icon icon={icons.control.right} />{t('common.actions.next')}</Button>
            </div>}
          </>}
        </div>}
      </Drawer.Body>
    </Drawer.Content>
  </Drawer>
}

export function RemovalImpactDrawer({ impact, title, onClose }: { impact: ImpactResult; title: string; onClose(): void }) {
  const { t } = useTranslation('dashboard')
  return <Drawer open onOpenChange={open => { if (!open) onClose() }}>
    <Drawer.Content>
      <Drawer.Header><Drawer.Title>{title}</Drawer.Title></Drawer.Header>
      <Drawer.Body className="min-h-0">
        <Drawer.Description className="mb-4">{t('integrity.savedImpact')}</Drawer.Description>
        <ImpactStatus status={impact.status} />
        <IntegrityIssues issues={impact.issues} />
        {impact.dependencies.length > 0 && <>
          <Heading level="h3" className="mt-4">{t('integrity.blockingDependencies')}</Heading>
          <ul className="divide-y divide-ui-border-base">{impact.dependencies.map((entry, index) => <li key={JSON.stringify([entry.sourceId, entry.path, index])} className="grid gap-1 py-2">
            <Text size="small">{entry.sourceTitle}</Text>
            <Text size="xsmall" className="break-all text-ui-fg-subtle">{entry.sourceModel} · {entry.path} · {entry.locale ?? t('common.status.shared')} · {t(entry.stage === 'published' ? 'common.status.published' : 'publishing.draftPerspective')}</Text>
          </li>)}</ul>
          {impact.dependencies.length === 25 && <Text size="xsmall" className="text-ui-fg-subtle">{t('integrity.dependencyLimit')}</Text>}
        </>}
      </Drawer.Body>
    </Drawer.Content>
  </Drawer>
}
