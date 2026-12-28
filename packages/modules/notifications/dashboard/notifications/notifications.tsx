import { IconButton, Icon, Button, Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle, Heading, Text, Switch, Popover, Skeleton } from 'aonida/ui'
import { InjectionZone } from 'aonida/dashboard/extensions/injection-zone.js'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Page, Section } from 'aonida/dashboard/layouts/page.js'
import { icons } from 'aonida/dashboard/components/icons.js'
import { useDashboardClient } from 'aonida/dashboard/api/dashboard-queries.js'
import type { NotificationPreference, NotificationRecord, NotificationTypeInfo } from '@aonida/modules/browser'
import { dashboardBasePath, dashboardDocumentPath } from 'aonida/dashboard/navigation/dashboard-routes.js'

export const notificationQueryRoot = ['dashboard', 'notifications'] as const
const inboxHref = `${dashboardBasePath}/inbox`

export function NotificationBell() {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const count = useQuery({
    queryKey: [...notificationQueryRoot, 'count'],
    queryFn: ({ signal }) => client.notifications({ limit: 1 }, signal),
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
  })
  const unread = count.isSuccess ? count.data.unreadCount : undefined
  const label = unread !== undefined ? t('notifications.openInbox', { count: unread })
    : count.isError ? t('notifications.openInboxUnavailable') : t('notifications.openInboxPending')
  return <Popover>
    <Popover.Trigger asChild><IconButton type="button" variant="ghost" size="base" aria-label={label} className="relative">
      <Icon icon={icons.navigation.notifications} />
      {unread !== undefined && unread > 0 && <span aria-hidden="true" className="absolute -end-0.5 -top-0.5 flex min-w-4 items-center justify-center rounded-full bg-ui-fg-error px-1 text-[10px] leading-4 text-white">{unread > 99 ? '99+' : unread}</span>}
    </IconButton></Popover.Trigger>
    <Popover.Content align="end" className="w-[min(24rem,calc(100vw-2rem))] gap-3 p-0">
      <div className="flex flex-row items-center justify-between border-b border-ui-border-base px-4 py-3">
      <Heading level="h3">{t('notifications.title')}</Heading>
        <a href={inboxHref} className="text-xs text-ui-fg-interactive underline-offset-4 hover:underline">{t('notifications.viewAll')}</a>
      </div>
      <NotificationFeed compact />
    </Popover.Content>
  </Popover>
}

export function NotificationInboxPage() {
  const { t } = useTranslation('dashboard')
  return <Page><InjectionZone name="notifications.before" context={{ view: 'inbox' }} />
    <Page.Header title={t('notifications.title')} subtitle={t('notifications.description')} />
    <Page.Body><NotificationFeed /></Page.Body>
  <InjectionZone name="notifications.after" context={{ view: 'inbox' }} /></Page>
}

function NotificationFeed({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const [category, setCategory] = useState('all')
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [mentionOnly, setMentionOnly] = useState(false)
  const [cursor, setCursor] = useState<string>()
  const [cursorHistory, setCursorHistory] = useState<(string | undefined)[]>([])
  const [actionError, setActionError] = useState(false)
  const types = useQuery({ queryKey: [...notificationQueryRoot, 'types'], queryFn: ({ signal }) => client.notificationTypes(signal), staleTime: 60_000 })
  const categories = types.data?.categories ?? []
  const typeMap = useMemo(() => new Map((types.data?.types ?? []).map(type => [type.name, type])), [types.data?.types])
  const activeCategory = compact ? undefined : category === 'all' ? undefined : category
  const activeType = !compact && mentionOnly && typeMap.has('comment.mentioned') ? 'comment.mentioned' : undefined
  const resetPage = () => { setCursor(undefined); setCursorHistory([]) }
  const query = useQuery({
    queryKey: [...notificationQueryRoot, compact ? 'recent' : 'inbox', activeCategory, activeType, unreadOnly, cursor],
    queryFn: ({ signal }) => client.notifications({ ...(activeCategory ? { category: activeCategory } : {}), ...(activeType ? { type: activeType } : {}), ...(unreadOnly ? { unread: true } : {}), ...(cursor ? { cursor } : {}), limit: compact ? 5 : 20 }, signal),
    gcTime: 0,
  })
  const allCategories = category === 'all' && !mentionOnly
  const filtered = !allCategories || unreadOnly || cursor !== undefined
  const items = query.data?.items ?? []
  const unreadCount = query.data?.unreadCount ?? 0
  const refresh = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: notificationQueryRoot }),
  ])
  const setRead = async (item: NotificationRecord) => {
    setActionError(false)
    try {
      await client.updateNotificationReadState({ action: item.readAt ? 'unread' : 'read', ids: [item.id] })
      await refresh()
    } catch { setActionError(true) }
  }
  const markAllRead = async () => {
    setActionError(false)
    try {
      await client.updateNotificationReadState({ action: 'allRead' })
      await refresh()
    } catch { setActionError(true) }
  }

  return <div className={compact ? 'max-h-[min(32rem,70vh)] overflow-y-auto' : 'grid gap-4'}>
    {!compact && <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap gap-2" role="group" aria-label={t('notifications.filterCategory')}>
        <Button type="button" variant={allCategories ? 'secondary' : "ghost"} size="sm" aria-pressed={allCategories} onClick={() => { setCategory('all'); setMentionOnly(false); resetPage() }}>{t('notifications.all')}</Button>
        {categories.map(value => <Button key={value} type="button" variant={category === value ? 'secondary' : "ghost"} size="sm" aria-pressed={category === value} onClick={() => { setCategory(value); setMentionOnly(false); resetPage() }}>{categoryLabel(value, t)}</Button>)}
        {typeMap.has('comment.mentioned') && <Button type="button" variant={mentionOnly ? 'secondary' : "ghost"} size="sm" aria-pressed={mentionOnly} onClick={() => { setCategory('all'); setMentionOnly(current => !current); resetPage() }}>{t('notifications.mentionFilter')}</Button>}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-sm"><Switch checked={unreadOnly} onCheckedChange={value => { setUnreadOnly(value); resetPage() }} />{t('notifications.unreadOnly')}</label>
        {query.isSuccess && <Text size="small" className="whitespace-nowrap text-ui-fg-subtle">{t('notifications.unreadCount', { count: unreadCount })}</Text>}
        <Button type="button" variant="secondary" size="sm" disabled={!query.isSuccess || unreadCount === 0 || query.isFetching} onClick={() => void markAllRead()}>{t('notifications.markAllRead')}</Button>
      </div>
    </div>}
    {actionError && <Text role="alert" size="small" className="px-4 text-ui-fg-error">{t('notifications.actionFailed')}</Text>}
    {query.isPending ? <div role="status" aria-label={t('common.status.loading')} className="grid gap-3 p-4">{[0, 1, 2].map(item => <Skeleton key={item} className="h-16 w-full" />)}</div>
      : query.isError ? <div role="alert" className="grid gap-2 p-4"><Text className="text-ui-fg-error">{t('notifications.loadFailed')}</Text><Button type="button" variant="secondary" size="sm" onClick={() => void refresh()}>{t('common.actions.retry')}</Button></div>
        : items.length === 0 ? <Empty className={compact ? 'min-h-40 p-5' : 'min-h-64'}><EmptyHeader><EmptyMedia variant="icon"><Icon icon={icons.navigation.notifications} /></EmptyMedia><EmptyTitle>{t(filtered ? 'notifications.emptyFiltered' : 'notifications.emptyTitle')}</EmptyTitle><EmptyDescription>{t(!allCategories || cursor ? 'notifications.adjustFilters' : unreadOnly ? 'notifications.emptyUnread' : 'notifications.emptyDescription')}</EmptyDescription></EmptyHeader></Empty>
          : <ul className="divide-y divide-ui-border-base rounded-lg border">
            {items.map(item => <NotificationRow key={item.id} item={item} definition={typeMap.get(item.type)} onReadState={() => void setRead(item)} />)}
          </ul>}
    {!compact && (cursorHistory.length > 0 || query.data?.nextCursor) && <div className="flex justify-center gap-2" role="group" aria-label={t('notifications.pagination')}>
      {cursorHistory.length > 0 && <Button type="button" variant="secondary" disabled={query.isFetching} onClick={() => {
        setCursor(cursorHistory[cursorHistory.length - 1])
        setCursorHistory(history => history.slice(0, -1))
      }}>{t('notifications.previousPage')}</Button>}
      {query.data?.nextCursor && <Button type="button" variant="secondary" loading={query.isFetching} disabled={query.isFetching} onClick={() => {
        setCursorHistory(history => [...history, cursor])
        setCursor(query.data!.nextCursor ?? undefined)
      }}>{t('notifications.nextPage')}</Button>}
    </div>}
  </div>
}

function NotificationRow({ item, definition, onReadState }: { item: NotificationRecord; definition?: NotificationTypeInfo | undefined; onReadState(): void }) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [openFailed, setOpenFailed] = useState(false)
  const target = notificationTarget(item)
  const message = definition ? t(definition.messageKey, { ...item.data, defaultValue: t('notifications.messages.generic') }) : t('notifications.messages.generic')
  const open = async () => {
    if (!target) return
    setOpenFailed(false)
    try {
      const { item: current } = await client.notification(item.id)
      const destination = notificationTarget(current)
      if (!destination) throw new Error('Notification destination is unavailable.')
      if (!current.readAt) {
        const { changed } = await client.updateNotificationReadState({ action: 'read', ids: [item.id] })
        if (!changed) throw new Error('Notification is unavailable.')
        await queryClient.invalidateQueries({ queryKey: notificationQueryRoot })
      }
      const url = new URL(destination.href, window.location.origin)
      await navigate({ href: url.pathname + url.search + url.hash })
    } catch { setOpenFailed(true) }
  }
  return <li style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 64px' }} className={`flex items-start gap-3 px-4 py-3 ${item.readAt ? '' : 'bg-ui-bg-subtle/40'}`}>
    <span aria-hidden="true" className={`mt-1.5 size-2 shrink-0 rounded-full ${item.readAt ? 'bg-transparent' : 'bg-ui-button-inverted'}`} />
    <div className="min-w-0 flex-1">
      {target ? <button type="button" onClick={() => void open()} className="block w-full text-start outline-none focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-ui-border-interactive">
        <Text size="small" className="font-medium">{message}</Text>
        <Text size="xsmall" className="mt-1 text-ui-fg-subtle">{t('notifications.createdAt', { date: new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(item.createdAt)) })}</Text>
        {openFailed && <Text role="alert" size="xsmall" className="mt-1 text-ui-fg-error">{t('notifications.actionFailed')}</Text>}
      </button> : <div><Text size="small" className="font-medium">{message}</Text><Text size="xsmall" className="mt-1 text-ui-fg-subtle">{t('notifications.resourceUnavailable')}</Text></div>}
    </div>
    <IconButton type="button" variant="ghost" size="xsmall" aria-label={t(item.readAt ? 'notifications.markUnread' : 'notifications.markRead')} title={t(item.readAt ? 'notifications.markUnread' : 'notifications.markRead')} onClick={onReadState}>
      <Icon icon={item.readAt ? icons.action.reopen : icons.status.success} />
    </IconButton>
  </li>
}

function notificationTarget(item: NotificationRecord): { href: string } | undefined {
  const resource = item.resource
  if (!resource || (resource.kind !== 'document' && resource.kind !== 'document.comment') || typeof resource.model !== 'string' || typeof resource.id !== 'string' ||
      (resource.stage !== 'draft' && resource.stage !== 'published')) return undefined
  const search = new URLSearchParams({ stage: resource.stage })
  if (typeof resource.locale === 'string') search.set('locale', resource.locale)
  const url = new URL(dashboardDocumentPath(resource.model, resource.id), window.location.origin)
  url.search = search.toString()
  if (resource.kind === 'document') return { href: url.pathname + url.search }
  if (typeof resource.threadId !== 'string' || typeof resource.commentId !== 'string') return undefined
  const link = new URLSearchParams({ comment: `${resource.threadId}:${resource.commentId}` })
  if (resource.anchor && resource.anchor.scope !== 'document') link.set('anchor', JSON.stringify(resource.anchor))
  url.hash = link.toString()
  return { href: url.pathname + url.search + url.hash }
}

export function NotificationPreferences() {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const query = useQuery({ queryKey: [...notificationQueryRoot, 'preferences'], queryFn: ({ signal }) => client.notificationPreferences(signal) })
  const [saving, setSaving] = useState<string | undefined>()
  const [error, setError] = useState(false)
  const preferences = query.data?.preferences ?? []
  const update = async (target: NotificationPreference, enabled: boolean) => {
    const key = `${target.category}:${target.channel}`
    setSaving(key); setError(false)
    const next = preferences.map(item => item.category === target.category && item.channel === target.channel ? { ...item, enabled } : item)
    try { await client.saveNotificationPreferences(next); await queryClient.invalidateQueries({ queryKey: [...notificationQueryRoot, 'preferences'] }) }
    catch { setError(true) } finally { setSaving(undefined) }
  }
  const groups = useMemo(() => {
    const map = new Map<string, NotificationPreference[]>()
    for (const item of preferences) map.set(item.category, [...(map.get(item.category) ?? []), item])
    return [...map.entries()]
  }, [preferences])
  return <Section>
    <Section.Header><Heading level="h2">{t('notifications.preferencesTitle')}</Heading><Text size="small" className="text-ui-fg-subtle">{t('notifications.preferencesDescription')}</Text></Section.Header>
    <Section.Body className="grid gap-6">
      {query.isPending ? <Skeleton className="h-24 w-full" /> : query.isError ? <div role="alert" className="grid gap-2"><Text className="text-ui-fg-error">{t('notifications.preferencesFailed')}</Text><Button type="button" variant="secondary" size="sm" onClick={() => void query.refetch()}>{t('common.actions.retry')}</Button></div>
        : groups.map(([category, items]) => <section key={category} className="grid gap-2"><Heading level="h3">{categoryLabel(category, t)}</Heading>
          {items.map(item => {
            const label = notificationChannelLabel(item.channel, t)
            return <label key={item.channel} className="flex items-center justify-between gap-4 rounded-md border px-3 py-2.5 text-sm">
              <span>{label}</span><Switch checked={item.enabled} disabled={saving !== undefined} onCheckedChange={enabled => void update(item, enabled)} aria-label={`${categoryLabel(category, t)}: ${label}`} />
            </label>
          })}
        </section>)}
      {error && <Text role="alert" className="text-ui-fg-error">{t('notifications.preferencesSaveFailed')}</Text>}
    </Section.Body>
  </Section>
}

function notificationChannelLabel(channel: string, t: ReturnType<typeof useTranslation>['t']) {
  return channel === 'inApp' || channel === 'email' || channel === 'sms'
    ? t(`notifications.channels.${channel}`)
    : channel
}

function categoryLabel(category: string, t: ReturnType<typeof useTranslation>['t']) {
  return t(`notifications.categories.${category}`, { defaultValue: category.split('.').map(part => part.replace(/^[a-z]/, letter => letter.toUpperCase())).join(' · ') })
}
