import { createContext, useContext, type ReactNode } from 'react'
import type { LocalizationWorkspace } from '@aonida/modules/browser'
import { getDocumentTitle, type DashboardModel } from 'aonida/contracts/dashboard'
import { useFormContext, useWatch } from 'react-hook-form'

interface TitleProps {
  model: DashboardModel
  workspace?: LocalizationWorkspace | undefined
  locale?: string | undefined
}

function editorTitlePath({ model, workspace, locale }: TitleProps) {
  const field = model.fields.find(item => item.name === model.titleField)
  if (!field || field.encrypted || field.sensitive) return undefined
  let path = field.name
  if (workspace) {
    if (field.localized) {
      const index = workspace.locales.findIndex(item => item.locale === (locale ?? workspace.sourceLocale))
      if (index < 0) return undefined
      path = `translations.l${index}.${path}`
    } else path = `shared.${path}`
  }
  return path
}

const TitleScope = createContext<TitleProps | null>(null)

export function EditorTitleScope({ children, ...scope }: TitleProps & { children: ReactNode }) {
  return <TitleScope.Provider value={scope}>{children}</TitleScope.Provider>
}

function useScopedTitle(scope: TitleProps) {
  const { model } = scope
  const path = editorTitlePath(scope)
  const { control, getValues } = useFormContext()
  // Subscribe only to the title branch. Read the current value even after a parent scope reset.
  useWatch({ control, name: path ?? '', disabled: !path })
  return path ? getDocumentTitle(model, { [model.titleField!]: getValues(path) }) ?? model.label : model.label
}

export function EditorTitle(props: TitleProps) {
  return useScopedTitle(props)
}

/** The localized, authorized display title used by the document heading. */
export function useEditorTitle() {
  const scope = useContext(TitleScope)
  if (!scope) throw new Error('useEditorTitle requires a document editor.')
  return useScopedTitle(scope)
}
