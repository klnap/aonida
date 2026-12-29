import type { LocalizationWorkspace } from '@aonida/modules/browser'
import { getDocumentTitle, type DashboardModel } from 'aonida/contracts/dashboard'
import { useFormContext, useWatch } from 'react-hook-form'

interface TitleProps {
  model: DashboardModel
  workspace?: LocalizationWorkspace | undefined
  locale?: string | undefined
}

export function EditorTitle({ model, workspace, locale }: TitleProps) {
  const field = model.fields.find(item => item.name === model.titleField)
  if (!field || field.encrypted || field.sensitive) return model.label
  let path = field.name
  if (workspace) {
    if (field.localized) {
      const index = workspace.locales.findIndex(item => item.locale === (locale ?? workspace.sourceLocale))
      if (index < 0) return model.label
      path = `translations.l${index}.${path}`
    } else path = `shared.${path}`
  }
  return <WatchedTitle key={path} model={model} path={path} />
}

function WatchedTitle({ model, path }: { model: DashboardModel; path: string }) {
  const { control, getValues } = useFormContext()
  // Subscribe only to the title branch. Read the current value even after a parent scope reset.
  useWatch({ control, name: path })
  return getDocumentTitle(model, { [model.titleField!]: getValues(path) }) ?? model.label
}
