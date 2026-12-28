import { createContext, use, useCallback, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { EditorSaveInspector, type SaveTrace } from './autosave.js'

type Registration = { id: number; trace: SaveTrace }
const Editors = createContext<readonly Registration[]>([])

export function SaveInspectorScope({ children }: { children: ReactNode }) {
  const sequence = useRef(0)
  const [editors, setEditors] = useState<readonly Registration[]>([])
  const register = useCallback((trace: SaveTrace) => {
    const entry = { trace, id: ++sequence.current }
    setEditors(current => [...current, entry])
    return () => setEditors(current => current.filter(item => item !== entry))
  }, [])
  if (!EditorSaveInspector) return children
  return <EditorSaveInspector value={register}><Editors value={editors}>{children}</Editors></EditorSaveInspector>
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
