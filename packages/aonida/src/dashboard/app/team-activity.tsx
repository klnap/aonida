import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useBootstrap, useDashboardClient } from '../api/dashboard-queries.js'
import { Avatar, AvatarGroup, AvatarGroupCount, AvatarImage } from '../components/ui/avatar.js'
import { Drawer } from '../components/ui/drawer.js'
import { Input } from '../components/ui/input.js'

export function TeamActivity() {
  const { t, i18n } = useTranslation('dashboard')
  const client = useDashboardClient()
  const bootstrap = useBootstrap().data
  const [query, setQuery] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const people = bootstrap?.teamActivity?.filter(person => person.id !== bootstrap.workspaceIdentity && person.lastActive) ?? []
  if (!people.length) return null
  const visible = people.filter(person => person.name.toLowerCase().includes(query.trim().toLowerCase()))
  const relative = new Intl.RelativeTimeFormat(i18n.language, { numeric: 'auto' })
  const minutes = (person: typeof people[number]) => Math.max(0, Math.floor((now - Date.parse(person.lastActive!)) / 60000))
  const avatar = (person: typeof people[number]) => <Avatar key={person.id} size="sm" fallback={person.name.slice(0, 2)}>
    {person.avatar && <AvatarImage alt="" src={client.avatarURL(person.avatar)} />}
  </Avatar>
  return <Drawer onOpenChange={open => { if (open) setNow(Date.now()); else setQuery('') }}>
    <Drawer.Trigger aria-label={t('account.teamActivity')} className="rounded-full">
      <AvatarGroup>{people.slice(0, 3).map(avatar)}{people.length > 3 && <AvatarGroupCount>+{people.length - 3}</AvatarGroupCount>}</AvatarGroup>
    </Drawer.Trigger>
    <Drawer.Content>
      <Drawer.Header><Drawer.Title>{t('account.teamActivity')}</Drawer.Title>
        <Drawer.Description>{t('account.activityHint')}</Drawer.Description>
      </Drawer.Header>
      <Drawer.Body>
        <Input type="search" aria-label={t('account.searchTeam')} placeholder={t('account.searchTeam')} value={query} onChange={event => setQuery(event.target.value)} />
        {[true, false].map(recent => {
          const group = visible.filter(person => (minutes(person) < 5) === recent)
          return group.length > 0 && <section key={String(recent)} className="mt-5">
            <h3 className="text-sm font-medium">{recent ? t('account.recentlyActive') : t('account.lastActive')}</h3>
            {group.map(person => {
              const age = minutes(person)
              return <div key={person.id} className="flex items-center gap-2 py-2 text-sm">
                {avatar(person)}<span className="min-w-0 flex-1 truncate">{person.name}</span>
                <time dateTime={person.lastActive} className="text-ui-fg-subtle">{age < 60 ? relative.format(-age, 'minute')
                  : age < 1440 ? relative.format(-Math.floor(age / 60), 'hour') : relative.format(-Math.floor(age / 1440), 'day')}</time>
              </div>
            })}
          </section>
        })}
        {!visible.length && <p className="py-4 text-sm">{t('account.noMatches')}</p>}
      </Drawer.Body>
    </Drawer.Content>
  </Drawer>
}
