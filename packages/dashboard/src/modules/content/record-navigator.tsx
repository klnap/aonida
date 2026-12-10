import { Icon } from '../../components/ui/icon.js'
import { dashboardRoutes } from '../../core/navigation/dashboard-routes.js'
import { useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useLocation, useNavigate } from '@tanstack/react-router'
import { icons } from '../../components/icons.js'
import { Button as IconButton } from '../../components/ui/button.js'
import { Tooltip } from "../../components/ui/tooltip.js"
import { Text } from '../../components/ui/typography.js'
import { collectionOptions, collectionTranslation, useDashboardClient } from '../../core/api/dashboard-queries.js'
import { allLocaleOption } from '../../core/workspace/locale-scope.js'
import { useDashboardToast } from '../../components/dashboard-toast.js'
import type { DashboardModel } from '@aonida/runtime/dashboard-contract'
import { useTranslation } from 'react-i18next'
import { message } from '../../i18n/errors.js'

export function RecordNavigator({ model, id, locale, allLocales, stage }: {
  model: DashboardModel; id: string; locale: string | undefined; allLocales: boolean; stage: 'draft' | 'published'
}) {
  const { t } = useTranslation('dashboard')
  const toast = useDashboardToast()
  const client = useDashboardClient()
  const navigate = useNavigate()
  const location = useLocation()
  const context = location.state.collectionNavigation
  const contextMatches = context?.model === model.id && context.anchor === locale && context.search.stage === stage
    && (model.localization === 'none' || (context.search.locale === allLocaleOption) === allLocales)
  const [busy, setBusy] = useState(false)
  const [pendingDirection, setPendingDirection] = useState<'previous' | 'next'>()
  const pending = useRef(false)
  const pageNumber = context?.search.page ?? 1
  const options = (page: number) => collectionOptions(client, model.id, { ...context?.search, stage, page }, locale, allLocales,
    collectionTranslation(model, context?.search.translation))
  const current = useQuery({ ...options(pageNumber), enabled: contextMatches })
  const result = current.isError ? undefined : current.data
  const index = result?.docs.findIndex(item => item.id === id) ?? -1
  const needsPrevious = pageNumber > 1 && index <= 0
  const needsNext = Boolean(result && pageNumber < result.totalPages && (index < 0 || index === result.docs.length - 1))
  const previous = useQuery({ ...options(Math.max(1, pageNumber - 1)), enabled: contextMatches && needsPrevious })
  const next = useQuery({ ...options(pageNumber + 1), enabled: contextMatches && needsNext })
  const candidates = [needsPrevious && !previous.isError ? previous.data : undefined, result, needsNext && !next.isError ? next.data : undefined]
    .filter((page): page is NonNullable<typeof result> => Boolean(page))
  const matches = candidates.filter(page => page.docs.some(row => row.id === id))
  // Adjacent requests have separate snapshots. Suppress positions when the record appears on two pages.
  const matchedPage = matches.length === 1 ? matches[0] : undefined
  const position = matchedPage?.docs.findIndex(row => row.id === id) ?? -1
  const outerPage = matchedPage && matchedPage.page < pageNumber && position === 0 && matchedPage.page > 1 ? matchedPage.page - 1
    : matchedPage && matchedPage.page > pageNumber && position === matchedPage.docs.length - 1 && matchedPage.page < matchedPage.totalPages
      ? matchedPage.page + 1 : undefined
  const edge = useQuery({ ...options(outerPage ?? pageNumber), enabled: contextMatches && outerPage !== undefined })
  if (!context || !contextMatches) return null
  if (outerPage !== undefined && edge.data && !edge.isError) candidates.push(edge.data)
  const neighbor = (direction: -1 | 1) => {
    if (!matchedPage || position < 0) return undefined
    const adjacent = matchedPage.docs[position + direction]
    if (adjacent) return { id: adjacent.id, page: matchedPage.page }
    const adjacentPage = candidates.find(page => page.page === matchedPage.page + direction && page.totalDocs === matchedPage.totalDocs
      && page.limit === matchedPage.limit && !page.docs.some(row => matchedPage.docs.some(current => current.id === row.id)))
    const row = direction < 0 ? adjacentPage?.docs.at(-1) : adjacentPage?.docs[0]
    return row && adjacentPage ? { id: row.id, page: adjacentPage.page } : undefined
  }
  const before = neighbor(-1), after = neighbor(1)
  const modelLabel = model.labels?.singular
  const previousLabel = modelLabel ? t('collections.navigator.previousModel', { model: modelLabel }) : t('collections.navigator.previous')
  const nextLabel = modelLabel ? t('collections.navigator.nextModel', { model: modelLabel }) : t('collections.navigator.next')
  const recordPosition = matchedPage && position >= 0
    ? t('collections.navigator.position', { current: (matchedPage.page - 1) * matchedPage.limit + position + 1, total: matchedPage.totalDocs }) : undefined
  const navigateRecord = async (target: { id: string; page: number }, direction: 'previous' | 'next') => {
    if (pending.current) return
    pending.current = true
    setPendingDirection(direction)
    setBusy(true)
    try {
      await navigate({ to: dashboardRoutes.document, params: { model: model.id, id: target.id },
        search: { locale: context.search.locale, stage }, state: { collectionNavigation: { ...context, search: { ...context.search, page: target.page } } } })
    } catch (cause) { toast.error(cause instanceof Error ? cause : message('errors.unexpected')) }
    finally { pending.current = false; setBusy(false); setPendingDirection(undefined) }
  }
  return <div className="flex shrink-0 items-center gap-1">
    <Tooltip content={previousLabel}><IconButton size="icon-sm" variant="ghost" aria-label={previousLabel} loading={pendingDirection === 'previous'} disabled={!before || busy} onClick={() => before && void navigateRecord(before, 'previous')}>
      <Icon icon={icons.control.left} /></IconButton></Tooltip>
    <Text size="xsmall" className="whitespace-nowrap tabular-nums text-muted-foreground" aria-live="polite">
      {recordPosition ?? <><span className="sr-only">{current.isFetching || previous.isFetching || next.isFetching ? t('collections.navigator.findingPosition') : t('collections.navigator.positionUnavailable')}</span><span aria-hidden="true">—</span></>}
    </Text>
    <Tooltip content={nextLabel}><IconButton size="icon-sm" variant="ghost" aria-label={nextLabel} loading={pendingDirection === 'next'} disabled={!after || busy} onClick={() => after && void navigateRecord(after, 'next')}>
      <Icon icon={icons.control.right} /></IconButton></Tooltip>
  </div>
}
