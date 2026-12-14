import { Icon } from '../components/ui/icon.js'
import { icons } from '../components/icons.js'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '../components/ui/button.js'
import { Container } from '../components/ui/surface.js'
import { Heading } from '../components/ui/typography.js'
import { Text } from '../components/ui/typography.js'
import { useTranslation } from 'react-i18next'
import { useDashboardPrompt } from '../components/dashboard-prompt.js'
import { InlineError } from '../components/dashboard-states.js'
import { useDashboardClient } from '../api/dashboard-queries.js'
import { layoutCustomizationEnabled, resolveLayout, toLayoutPreference, validateLayoutDefinition } from './resolve-layout.js'
import type { LayoutDefinition, LayoutEntry, LayoutPreference } from './types.js'

/** Persistent personal/project layout state shared by framework-owned Dashboard surfaces. */
export function useDashboardLayout(definition: LayoutDefinition, workspaceIdentity: string | undefined, actorIdentity: string | undefined, label: (entry: LayoutEntry) => string, customizationLabel?: string, dialog?: { close(): void }) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const confirm = useDashboardPrompt()
  validateLayoutDefinition(definition)
  const layoutQueryKey = ['dashboard', 'layouts', client.recoveryEndpoint, workspaceIdentity, actorIdentity, definition.id]
  const available = layoutCustomizationEnabled && Boolean(workspaceIdentity && actorIdentity) && definition.id.length <= 120
  const layouts = useQuery({
    queryKey: layoutQueryKey,
    queryFn: ({ signal }) => client.getLayouts(definition.id, signal),
    enabled: available,
  })
  const [draft, setDraft] = useState<{ preference: LayoutPreference; projectRevision: number | null }>()
  const [pendingAction, setPendingAction] = useState<'save-personal' | 'save-project' | 'reset-personal' | 'reset-project'>()
  const saving = pendingAction !== undefined
  const savingLayout = useRef(false)
  const [error, setError] = useState<unknown>()
  useEffect(() => {
    setDraft(undefined)
    setError(undefined)
  }, [workspaceIdentity, actorIdentity, definition.id])
  const state = available ? layouts.data?.layouts : undefined
  const resolved = useMemo(() => resolveLayout(definition, {
    personal: draft?.preference ?? state?.personal?.preference,
    project: state?.project?.preference,
  }), [definition, draft, state?.personal?.preference, state?.project?.preference])
  const canEdit = available && layouts.isSuccess
  function startEditing() {
    if (!canEdit || draft) return
    setError(undefined)
    setDraft({ preference: toLayoutPreference(resolved), projectRevision: state?.project?.revision ?? null })
  }
  function cancelEditing() {
    setError(undefined)
    setDraft(undefined)
    dialog?.close()
  }

  async function persist(action: NonNullable<typeof pendingAction>, operation: () => Promise<unknown>) {
    if (savingLayout.current) return
    savingLayout.current = true
    setPendingAction(action)
    setError(undefined)
    try { await operation(); setDraft(undefined); dialog?.close() }
    catch (reason) { setError(reason) }
    finally {
      try { await queryClient.invalidateQueries({ queryKey: layoutQueryKey }) }
      finally {
        savingLayout.current = false
        setPendingAction(undefined)
      }
    }
  }
  function change(entry: LayoutEntry, direction: 'up' | 'down' | 'toggle') {
    if (draft === undefined) return
    const entries = [...(resolved.zones[entry.zone] ?? [])]
    const hidden = [...resolved.hidden]
    const index = entries.findIndex(item => item.id === entry.id)
    if (direction === 'toggle') {
      if (!entry.hideable || entry.required) return
      if (index >= 0) { entries.splice(index, 1); hidden.push(entry) }
      else { hidden.splice(hidden.findIndex(item => item.id === entry.id), 1); entries.push(entry) }
    } else {
      const next = index + (direction === 'up' ? -1 : 1)
      if (index < 0 || next < 0 || next >= entries.length) return
      entries.splice(index, 1); entries.splice(next, 0, entry)
    }
    setDraft({ ...draft, preference: toLayoutPreference({ zones: { ...resolved.zones, [entry.zone]: entries }, hidden }) })
  }
  async function saveProject(reset = false) {
    if (!draft) return
    const revision = draft.projectRevision
    if (!await confirm(t => ({
      title: t(reset ? 'navigation.home.resetProject' : 'navigation.home.saveProject'),
      description: t(reset ? 'navigation.layout.resetProjectDescription' : 'navigation.layout.saveProjectDescription'),
      confirmText: t(reset ? 'navigation.home.resetProject' : 'navigation.home.saveProject'),
      cancelText: t('common.actions.cancel'),
    }))) return
    if (reset) {
      if (revision !== null) await persist('reset-project', () => client.resetProjectLayout(definition.id, revision))
    } else await persist('save-project', () => client.saveProjectLayout(definition.id, draft.preference, revision))
  }
  async function savePersonal(reset = false) {
    if (reset) await persist('reset-personal', () => client.resetPersonalLayout(definition.id))
    else if (draft) await persist('save-personal', () => client.savePersonalLayout(definition.id, draft.preference))
  }

  const entries = [...Object.values(resolved.zones).flat(), ...resolved.hidden]
  const personal = <Button type="button" size="sm" variant={dialog ? "default" : 'secondary'} loading={pendingAction === 'save-personal'} disabled={!canEdit || saving} onClick={() => void savePersonal()}><Icon icon={icons.action.save} />{t('navigation.home.savePersonal')}</Button>
  const project = <Button type="button" size="sm" variant="secondary" loading={pendingAction === 'save-project'} disabled={!canEdit || saving} onClick={() => void saveProject()}><Icon icon={icons.action.save} />{t('navigation.home.saveProject')}</Button>
  const secondaryActions = <>
    {state?.personal && <Button type="button" size="sm" variant="ghost" loading={pendingAction === 'reset-personal'} disabled={!canEdit || saving} onClick={() => void savePersonal(true)}><Icon icon={icons.action.restore} />{t('navigation.home.resetPersonal')}</Button>}
    {state?.project && <Button type="button" size="sm" variant="ghost" loading={pendingAction === 'reset-project'} disabled={!canEdit || saving} onClick={() => void saveProject(true)}><Icon icon={icons.action.restore} />{t('navigation.home.resetProject')}</Button>}
    <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={cancelEditing}>{t('common.actions.cancel')}</Button>
  </>
  const actions = !draft ? null : dialog
    ? <>{secondaryActions}{project}{personal}</>
    : <>{personal}{project}{secondaryActions}</>
  const editor = available && <>
    {!draft ? <div className="flex justify-end"><Button type="button" size="sm" variant="secondary" disabled={!canEdit}
      onClick={startEditing}><Icon icon={icons.action.configure} />{customizationLabel ?? t('navigation.layout.customize')}</Button></div>
      : <Container className={dialog ? 'grid gap-3 border-0 bg-transparent p-0 shadow-none' : 'grid gap-3 p-4'}>
        {!dialog && <Heading level="h2">{customizationLabel ?? t('navigation.layout.customize')}</Heading>}
        {layouts.isError && <InlineError error={layouts.error} retry={() => void layouts.refetch()} />}
        {error !== undefined && <InlineError error={error} />}
        <ul className="grid gap-2">{entries.map(entry => {
          const index = (resolved.zones[entry.zone] ?? []).findIndex(item => item.id === entry.id)
          const hidden = index < 0
          const name = label(entry)
          return <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2"><Text>{name}</Text><div className="flex gap-1">
            <Button type="button" size="sm" variant="secondary" disabled={saving || hidden || index <= 0} onClick={() => change(entry, 'up')} aria-label={t('navigation.home.moveUp', { name })}><Icon icon={icons.control.moveUp} /></Button>
            <Button type="button" size="sm" variant="secondary" disabled={saving || hidden || index === (resolved.zones[entry.zone]?.length ?? 0) - 1} onClick={() => change(entry, 'down')} aria-label={t('navigation.home.moveDown', { name })}><Icon icon={icons.control.moveDown} /></Button>
            <Button type="button" size="sm" variant="secondary" disabled={saving || !entry.hideable || entry.required}
              onClick={() => change(entry, 'toggle')} aria-label={t(hidden ? 'navigation.layout.showItem' : 'navigation.layout.hideItem', { name })}>
              {hidden ? <Icon icon={icons.action.preview} /> : <Icon icon={icons.control.hide} />}{t(hidden ? 'navigation.home.showWidget' : 'navigation.home.hideWidget')}
            </Button>
          </div></li>
        })}</ul>
        {!dialog && <div className="flex flex-wrap gap-2">{actions}</div>}
      </Container>}
    {layouts.isError && !draft && <InlineError error={layouts.error} retry={() => void layouts.refetch()} />}
  </>

  return { resolved, editor, layouts, available, canEdit, editing: draft !== undefined, startEditing, cancelEditing, saving, actions }
}
