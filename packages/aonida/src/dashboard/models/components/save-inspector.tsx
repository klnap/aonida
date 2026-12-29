import { createContext, use, useCallback, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { EditorRuleInspector, EditorSaveInspector, type RuleTrace, type SaveTrace } from './autosave.js'

type Registration = { id: number; trace: SaveTrace }
type RuleRegistration = { id: number; trace: RuleTrace }
const Editors = createContext<readonly Registration[]>([])
const RuleEditors = createContext<readonly RuleRegistration[]>([])

export function SaveInspectorScope({ children }: { children: ReactNode }) {
  const sequence = useRef(0)
  const [editors, setEditors] = useState<readonly Registration[]>([])
  const [ruleEditors, setRuleEditors] = useState<readonly RuleRegistration[]>([])
  const register = useCallback((trace: SaveTrace) => {
    const entry = { trace, id: ++sequence.current }
    setEditors(current => [...current, entry])
    return () => setEditors(current => current.filter(item => item !== entry))
  }, [])
  const registerRules = useCallback((trace: RuleTrace) => {
    const entry = { trace, id: ++sequence.current }
    setRuleEditors(current => [...current, entry])
    return () => setRuleEditors(current => current.filter(item => item !== entry))
  }, [])
  if (!EditorSaveInspector || !EditorRuleInspector) return children
  return <EditorSaveInspector value={register}><EditorRuleInspector value={registerRules}><Editors value={editors}><RuleEditors value={ruleEditors}>{children}</RuleEditors></Editors></EditorRuleInspector></EditorSaveInspector>
}

function SaveHistory({ id, trace }: Registration) {
  const { t } = useTranslation('dashboard')
  const history = useSyncExternalStore(trace.subscribe, trace.snapshot, trace.snapshot)
  return <details>
    <summary>{t('extensionInspector.editorSaves', { id })}</summary>
    {history.length === 0 && <p>{t('extensionInspector.waitingForSave')}</p>}
    <ol>{history.map(({ phase, baseline, attempt, elapsed }, index) =>
      <li key={index}>{t('extensionInspector.saveObservation', { phase, baseline, attempt, elapsed })}</li>)}</ol>
  </details>
}

export function InspectorSaves() {
  return use(Editors).map(entry => <SaveHistory key={entry.id} {...entry} />)
}

function RuleHistory({ id, trace }: RuleRegistration) {
  const { t } = useTranslation('dashboard')
  const history = useSyncExternalStore(trace.subscribe, trace.snapshot, trace.snapshot)
  return <details>
    <summary>{t('extensionInspector.fieldRules', { id })}</summary>
    <ol>{history.map((event, index) => <li key={index}>{event.path} · {event.kind} · {event.owner} · {event.rule} · {event.dependencies.join(', ') || t('extensionInspector.noDependencies')} · {event.result}{event.rowIdentity ? ` · ${event.rowIdentity}` : ''}</li>)}</ol>
  </details>
}

export function InspectorRules() {
  return use(RuleEditors).map(entry => <RuleHistory key={entry.id} {...entry} />)
}
