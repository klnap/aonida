import { Page } from '../../layouts/page.js'
import { SingletonEditor } from './document-view.js'

export function SingletonView({ model }: { model: string }) {
  return <Page className="gap-y-3 sm:gap-y-3"><SingletonEditor model={model} /></Page>
}
