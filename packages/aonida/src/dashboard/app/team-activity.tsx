import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useBootstrap, useDashboardClient } from '../api/dashboard-queries.js'
import { Avatar, AvatarGroup, AvatarGroupCount } from '../components/ui/avatar.js'
import { Drawer } from '../components/ui/drawer.js'
import { Input } from '../components/ui/input.js'
import { activityAge } from './team-activity-time.js'

const empty = [] as const

export function TeamActivity() {
  const { t, i18n } = useTranslation('dashboard')
  const client = useDashboardClient()
  const bootstrap = useBootstrap()
  const viewer = bootstrap.data?.workspaceIdentity
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const refresh = useQuery({
    queryKey: ['dashboard', 'team-activity', viewer, bootstrap.data?.accessScope, bootstrap.dataUpdatedAt],
    enabled: open && Boolean(viewer), queryFn: ({ signal }) => client.getTeamActivity(viewer!, signal),
    retry: false, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false,
  })
  const snapshot = refresh.isError ? empty : refresh.data?.people ?? bootstrap.data?.teamActivity ?? empty
  useEffect(() => {
    let timer: number | undefined
    const update = () => {
      clearTimeout(timer)
      if (document.visibilityState !== 'visible') return
      const time = Date.now()
      setNow(time)
      let next = Infinity
      for (const person of snapshot) {
        const age = activityAge(person.lastActive, time)
        if (age === undefined || person.id === viewer) continue
        const boundary = open ? age + 1 : age < 5 ? 5 : 60
        next = Math.min(next, Date.parse(person.lastActive!) + boundary * 60_000)
      }
      if (Number.isFinite(next)) timer = window.setTimeout(update, Math.max(1, next - time))
    }
    update()
    document.addEventListener('visibilitychange', update)
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', update) }
  }, [snapshot, open, viewer])
  const people = snapshot.filter(person => person.id !== viewer)
  if (!viewer || (!people.length && !open && !refresh.isError)) return null
  const visible = people.filter(person => person.name.toLowerCase().includes(query.trim().toLowerCase()))
  const relative = new Intl.RelativeTimeFormat(i18n.language, { numeric: 'auto' })
  const recent = (person: typeof people[number]) => (activityAge(person.lastActive, now) ?? Infinity) < 5
  const active = people.filter(recent)
  const avatar = (person: typeof people[number]) => (
    <Avatar
      key={person.id}
      size="sm"
      src={person.avatar ? client.avatarURL(person.avatar) : undefined}
      fallback={person.name.slice(0, 2)}
    />
  )
  return <Drawer open={open} onOpenChange={value => { setOpen(value); setNow(Date.now()); if (!value) setQuery('') }}>
    <Drawer.Trigger aria-label={t('account.teamActivity')} className="rounded-full">
      <AvatarGroup>{active.slice(0, 3).map(avatar)}{active.length > 3 && <AvatarGroupCount>+{active.length - 3}</AvatarGroupCount>}
        {!active.length && <span className="px-2 text-xs text-ui-fg-subtle">{t('account.teamActivity')}</span>}
      </AvatarGroup>
    </Drawer.Trigger>
    <Drawer.Content>
      <Drawer.Header><Drawer.Title>{t('account.teamActivity')}</Drawer.Title>
        <Drawer.Description>{t('account.activityHint')}</Drawer.Description>
      </Drawer.Header>
      <Drawer.Body>
        <Input type="search" aria-label={t('account.searchTeam')} placeholder={t('account.searchTeam')} value={query} onChange={event => setQuery(event.target.value)} />
        {refresh.isFetching ? <p role="status">{t('common.status.loading')}</p> : refresh.isError
          ? <p role="alert">{t('account.teamUnavailable')}</p> : !visible.length
          ? <p className="py-4 text-sm">{t('account.noMatches')}</p> : [true, false].map(current => {
            const group = visible.filter(person => recent(person) === current)
            return group.length > 0 && <section key={String(current)} className="mt-5">
              <h3 className="text-sm font-medium">{current ? t('account.recentlyActive') : t('account.lastActive')}</h3>
              {group.map(person => {
                const age = activityAge(person.lastActive, now)
                return <div key={person.id} className="flex items-center gap-2 py-2 text-sm">
                  {avatar(person)}<span className="min-w-0 flex-1 truncate">{person.name}</span>
                  {age === undefined ? <span className="text-ui-fg-subtle">{t('account.noRecentActivity')}</span>
                    : <time dateTime={person.lastActive} className="text-ui-fg-subtle">{age === 0 ? t('account.activeWithinMinute') : relative.format(-age, 'minute')}</time>}
                </div>
              })}
            </section>
          })}
      </Drawer.Body>
    </Drawer.Content>
  </Drawer>
}

export const collaboration = {
  id: 'collaboration',
  slots: { 'shell.header.end': { id: 'team', component: TeamActivity, order: 10 } },
} as const
