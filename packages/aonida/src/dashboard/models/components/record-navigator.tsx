import { Icon } from '../../components/ui/icon.js'
import { dashboardRoutes } from '../../navigation/dashboard-routes.js'
import { useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useLocation, useNavigate } from '@tanstack/react-router'
import { icons } from '../../components/icons.js'
import { IconButton } from '../../components/ui/button.js'
import { Tooltip } from '../../components/ui/tooltip.js'
import { Text } from '../../components/ui/typography.js'
import { collectionOptions, collectionTranslation, useDashboardClient } from '../../api/dashboard-queries.js'
import { allLocaleOption } from '../../workspace/locale-scope.js'
import { useDashboardToast } from '../../components/dashboard-toast.js'
import type { DashboardModel } from 'aonida/contracts/dashboard'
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
  const pageInfo = (page: NonNullable<typeof result>) => page.pagination !== false && page.pagination.mode === 'page' ? page.pagination : undefined
  const index = result?.results.findIndex(item => item.id === id) ?? -1
  const needsPrevious = pageNumber > 1 && index <= 0
  const needsNext = Boolean(result && pageNumber < (pageInfo(result)?.total?.pages ?? pageNumber) && (index < 0 || index === result.results.length - 1))
  const previous = useQuery({ ...options(Math.max(1, pageNumber - 1)), enabled: contextMatches && needsPrevious })
  const next = useQuery({ ...options(pageNumber + 1), enabled: contextMatches && needsNext })
  const candidates = [needsPrevious && !previous.isError ? previous.data : undefined, result, needsNext && !next.isError ? next.data : undefined]
    .filter((page): page is NonNullable<typeof result> => Boolean(page))
  const matches = candidates.filter(page => page.results.some(row => row.id === id))
  // Adjacent requests have separate snapshots. Suppress positions when the record appears on two pages.
  const matchedPage = matches.length === 1 ? matches[0] : undefined
  const matchedInfo = matchedPage && pageInfo(matchedPage)
  const position = matchedPage?.results.findIndex(row => row.id === id) ?? -1
  const outerPage = matchedPage && matchedInfo && matchedInfo.page < pageNumber && position === 0 && matchedInfo.page > 1 ? matchedInfo.page - 1
    : matchedPage && matchedInfo && matchedInfo.page > pageNumber && position === matchedPage.results.length - 1 && matchedInfo.page < (matchedInfo.total?.pages ?? matchedInfo.page)
      ? matchedInfo.page + 1 : undefined
  const edge = useQuery({ ...options(outerPage ?? pageNumber), enabled: contextMatches && outerPage !== undefined })
  if (!context || !contextMatches) return null
  if (outerPage !== undefined && edge.data && !edge.isError) candidates.push(edge.data)
  const neighbor = (direction: -1 | 1) => {
    if (!matchedPage || position < 0) return undefined
    if (!matchedInfo) return undefined
    const adjacent = matchedPage.results[position + direction]
    if (adjacent) return { id: adjacent.id, page: matchedInfo.page }
    const adjacentPage = candidates.find(candidate => {
      const info = pageInfo(candidate)
      return info?.page === matchedInfo.page + direction && info.total?.items === matchedInfo.total?.items &&
        info.limit === matchedInfo.limit && !candidate.results.some(row => matchedPage.results.some(current => current.id === row.id))
    })
    const row = direction < 0 ? adjacentPage?.results.at(-1) : adjacentPage?.results[0]
    const adjacentInfo = adjacentPage && pageInfo(adjacentPage)
    return row && adjacentInfo ? { id: row.id, page: adjacentInfo.page } : undefined
  }
  const before = neighbor(-1), after = neighbor(1)
  const modelLabel = model.labels?.singular
  const previousLabel = modelLabel ? t('collections.navigator.previousModel', { model: modelLabel }) : t('collections.navigator.previous')
  const nextLabel = modelLabel ? t('collections.navigator.nextModel', { model: modelLabel }) : t('collections.navigator.next')
  const recordPosition = matchedPage && matchedInfo && position >= 0 && matchedInfo.total
    ? t('collections.navigator.position', { current: (matchedInfo.page - 1) * matchedInfo.limit + position + 1, total: matchedInfo.total.items }) : undefined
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
    <Tooltip content={previousLabel}><IconButton size="small" variant="ghost" aria-label={previousLabel} loading={pendingDirection === 'previous'} disabled={!before || busy} onClick={() => before && void navigateRecord(before, 'previous')}>
      <Icon icon={icons.control.left} /></IconButton></Tooltip>
    <Text size="xsmall" className="whitespace-nowrap tabular-nums text-ui-fg-subtle" aria-live="polite">
      {recordPosition ?? <><span className="sr-only">{current.isFetching || previous.isFetching || next.isFetching ? t('collections.navigator.findingPosition') : t('collections.navigator.positionUnavailable')}</span><span aria-hidden="true">—</span></>}
    </Text>
    <Tooltip content={nextLabel}><IconButton size="small" variant="ghost" aria-label={nextLabel} loading={pendingDirection === 'next'} disabled={!after || busy} onClick={() => after && void navigateRecord(after, 'next')}>
      <Icon icon={icons.control.right} /></IconButton></Tooltip>
  </div>
}
