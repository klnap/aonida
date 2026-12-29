// @vitest-environment jsdom
import { act, use, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vite-plus/test'
import { EditorRuleInspector, EditorSaveInspector, ruleObservations, saveObservations } from './autosave.js'
import { InspectorRules, InspectorSaves, SaveInspectorScope } from './save-inspector.js'

vi.mock('react-i18next', () => ({ useTranslation: () => ({
    t: (key: string, values: { phase?: string; id?: number } = {}) => values.phase ?? (values.id === undefined ? key : `${key}:${values.id}`),
}) }))
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

test('closing inspection releases history without remounting the editor or retaining detached writes', async () => {
  const element = document.createElement('div')
  const root = createRoot(element)
  const trace = saveObservations()
  let mounts = 0
  function Editor() {
    const register = use(EditorSaveInspector!)
    useEffect(() => { mounts++; return register?.(trace) }, [register])
    return null
  }
  const render = (open: boolean, mounted = true) => act(async () => root.render(
    <SaveInspectorScope>{mounted && <Editor />}{open && <InspectorSaves />}</SaveInspectorScope>,
  ))
  try {
    await render(false)
    trace.record('sending', 3)
    await render(true)
    expect(element.querySelectorAll('li')).toHaveLength(0)
    await act(async () => trace.record('sending', 4))
    expect(element.querySelector('li')?.textContent).toBe('sending')
    await render(false)
    expect(trace.snapshot()).toEqual([])
    await render(true)
    expect(mounts).toBe(1)
    await render(true, false)
    expect(element.querySelector('details')).toBeNull()
    trace.record('acknowledged', 5)
    expect(trace.snapshot()).toEqual([])
  } finally {
    await act(async () => root.unmount())
  }
})

test('field rule traces are opt-in and released when the Inspector closes', async () => {
  const element = document.createElement('div')
  const root = createRoot(element)
  const trace = ruleObservations()
  function Editor() {
    const register = use(EditorRuleInspector!)
    useEffect(() => register?.(trace), [register])
    return null
  }
  const event = { path: 'body.title', kind: 'required' as const, owner: 'article', rule: 'requiredWhen', dependencies: ['enabled'], result: 'required', rowIdentity: 'itm_00000000000000000000000000' }
  const render = (open: boolean, mounted = true) => act(async () => root.render(
    <SaveInspectorScope>{mounted && <Editor />}{open && <InspectorRules />}</SaveInspectorScope>,
  ))
  try {
    trace.record(event)
    expect(trace.snapshot()).toEqual([])
    await render(true)
    await act(async () => trace.record(event))
    expect(element.querySelector('li')?.textContent).toContain('body.title · required · article · requiredWhen · enabled · required · itm_00000000000000000000000000')
    await render(false)
    expect(trace.snapshot()).toEqual([])
    trace.record(event)
    expect(trace.snapshot()).toEqual([])
  } finally {
    await act(async () => root.unmount())
  }
})
