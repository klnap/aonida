import { Page } from '../../layouts/page.js'
import { ExtensionScope } from '../../extensions/scope.js'
import { SingletonEditor } from './document-view.js'

export function SingletonView({ model }: { model: string }) {
  return <ExtensionScope model={model} view="singleton">
    <Page className="gap-y-3 sm:gap-y-3"><SingletonEditor model={model} /></Page>
  </ExtensionScope>
}
