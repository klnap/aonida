import { useEffect, useMemo, useState } from 'react'
import { FocusModal } from '../../components/ui/focus-modal.js'
import { Button } from '../../components/ui/button.js'
import { Heading } from '../../components/ui/typography.js'
import { Text } from '../../components/ui/typography.js'
import { useDashboardPrompt } from '../../components/dashboard-prompt.js'
import { dashboardErrorMessage } from '../../i18n/errors.js'
import { useTranslation } from 'react-i18next'
import type { HierarchyNode, HierarchySnapshot } from '@aonida/backend/dashboard-contract'
import { HierarchyTree, TreePicker } from './hierarchy-components.js'
import { isHierarchyDescendant, placeHierarchyNode, projectHierarchyMove } from './hierarchy-projection.js'

export function HierarchyOrganizer({ open, onOpenChange, snapshot, save, label, onOpenDocument }: {
  open: boolean
  onOpenChange(open: boolean): void
  snapshot: HierarchySnapshot
  save(input: { expectedVersion: number; placements: readonly { id: string; parentId: string | null; rank: number }[] }): Promise<HierarchySnapshot>
  label: string
  onOpenDocument(id: string): void
}) {
  const { t } = useTranslation('dashboard')
  const prompt = useDashboardPrompt()
  const [baseline, setBaseline] = useState(snapshot.nodes)
  const [baselineVersion, setBaselineVersion] = useState(snapshot.version)
  const [nodes, setNodes] = useState(snapshot.nodes)
  const [error, setError] = useState<string>()
  const [conflicts, setConflicts] = useState<ReadonlySet<string>>(new Set())
  const [saving, setSaving] = useState(false)
  const [moved, setMoved] = useState<ReadonlySet<string>>(new Set())
  const [movingId, setMovingId] = useState<string>()
  const changed = useMemo(() => changedNodes(baseline, nodes, moved), [baseline, nodes, moved])
  const dirty = changed.size > 0

  useEffect(() => {
    if (dirty || saving) return
    setBaseline(snapshot.nodes)
    setNodes(snapshot.nodes)
    setBaselineVersion(snapshot.version)
  }, [dirty, saving, snapshot])

  const close = async () => {
    if (dirty && !await prompt(t => ({ title: t('hierarchy.discardTitle'), description: t('hierarchy.discardDescription'), confirmText: t('common.actions.discard'), cancelText: t('common.actions.cancel'), variant: 'danger' }))) return false
    setNodes(snapshot.nodes)
    setBaseline(snapshot.nodes)
    setBaselineVersion(snapshot.version)
    setError(undefined)
    setConflicts(new Set())
    setMoved(new Set())
    onOpenChange(false)
    return true
  }
  const openDocument = async (id: string) => {
    if (await close()) onOpenDocument(id)
  }
  const place = (id: string, parentId: string | null, rank: number) => {
    const node = nodes.find(node => node.id === id)
    if (!node) return
    if (node.parentId === parentId) {
      const currentRank = nodes.filter(sibling => sibling.parentId === parentId && precedes(sibling, node)).length
      if (currentRank === rank) return
    }
    setNodes(current => placeHierarchyNode(current, id, parentId, rank))
    setMoved(current => new Set([...current, id]))
    setConflicts(new Set())
    setError(undefined)
  }
  const move = (id: string, targetId: string, position: 'before' | 'after' | 'on', placement?: { parentId: string | null; rank: number }) => {
    const next = placement ?? projectHierarchyMove(nodes, id, targetId, position, 0, 16)
    if (next) place(id, next.parentId, next.rank)
  }
  const persist = async () => {
    if (!dirty || saving) return
    setSaving(true)
    setError(undefined)
    try {
      const saved = await save({ expectedVersion: baselineVersion, placements: nodes.map(({ id, parentId, rank }) => ({ id, parentId, rank })) })
      setNodes(saved.nodes)
      setBaseline(saved.nodes)
      setBaselineVersion(saved.version)
      setConflicts(new Set())
      setMoved(new Set())
      onOpenChange(false)
    } catch (reason) {
      const params = reason && typeof reason === 'object' && 'params' in reason ? (reason as { params?: Record<string, unknown> }).params : undefined
      const ids = typeof params?.documentIds === 'string' ? params.documentIds.split(',').filter(Boolean) : []
      setConflicts(new Set(ids))
      setError(dashboardErrorMessage(t, reason))
    } finally { setSaving(false) }
  }

  return <FocusModal open={open} onOpenChange={next => { if (!next) void close() }}>
    <FocusModal.Content>
      <FocusModal.Header><FocusModal.Title asChild><Heading level="h2">{t('hierarchy.organize', { collection: label })}</Heading></FocusModal.Title></FocusModal.Header>
      <FocusModal.Body scrollArea={false} className="flex flex-col overflow-hidden">
        {error && <Text role="alert" size="small" className="shrink-0 border-b border-destructive/30 bg-destructive/10 px-4 py-2">{error}</Text>}
        <HierarchyTree organizer nodes={nodes} label={label} onOpen={id => { void openDocument(id) }} onMove={move} onMoveTo={setMovingId} changedIds={changed} conflictIds={conflicts} allowDrag />
      </FocusModal.Body>
      <FocusModal.Footer><Button type="button" variant="secondary" onClick={() => void close()} disabled={saving}>{t('common.actions.cancel')}</Button><Button type="button" onClick={() => void persist()} disabled={!dirty || saving}>{saving ? t('common.status.saving') : t('common.actions.save')}</Button></FocusModal.Footer>
    </FocusModal.Content>
    {movingId && <TreePicker open onOpenChange={next => { if (!next) setMovingId(undefined) }} label={t('hierarchy.chooseParent')} allowRoot
      nodes={nodes.filter(node => node.id !== movingId && !isHierarchyDescendant(nodes, node.id, movingId))}
      value={nodes.flatMap(node => node.id === movingId && node.parentId ? [node.parentId] : [])}
      onChange={ids => {
        const parentId = ids[0] ?? null
        if (nodes.find(node => node.id === movingId)?.parentId !== parentId) {
          place(movingId, parentId, nodes.filter(node => node.parentId === parentId).length)
        }
      }} />}
  </FocusModal>
}

function changedNodes(before: readonly HierarchyNode[], after: readonly HierarchyNode[], moved: ReadonlySet<string>): ReadonlySet<string> {
  const prior = new Map(before.map(node => [node.id, node]))
  const current = new Map(after.map(node => [node.id, node]))
  const changed = new Set<string>()
  for (const id of moved) {
    const old = prior.get(id)
    const next = current.get(id)
    if (!old || !next) continue
    if (old.parentId !== next.parentId) {
      changed.add(id)
      continue
    }
    const reordered = before.some(sibling => {
      if (sibling.id === id || sibling.parentId !== old.parentId) return false
      const updated = current.get(sibling.id)
      return updated?.parentId === next.parentId && precedes(sibling, old) !== precedes(updated, next)
    })
    if (reordered) changed.add(id)
  }
  return changed
}

function precedes(left: HierarchyNode, right: HierarchyNode): boolean {
  return (left.rank - right.rank || left.id.localeCompare(right.id)) < 0
}
