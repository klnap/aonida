import { Page } from '../../layouts/page.js'
import { SingletonEditor } from './document-view.js'

export function SingletonView({ model }: { model: string }) {
  return <Page><SingletonEditor model={model} /></Page>
}
