import type { ReactNode } from 'react'
import { Page } from '../../layouts/page.js'
import { Composition, Fields } from '../composer.js'
import { Regions, type RenderRegion, type ViewRegions } from '../view-regions.js'
import { ModelTable } from './collection-view.js'
import { ModelForm } from './document-view.js'

type Common = { model: string; regions?: ViewRegions; children?: ReactNode | RenderRegion }
type Detail = Common & { id: string }
type List = Common & { pageSize?: number }

function ListRoot({ model, regions, children, pageSize }: List) {
  const overrides = children === undefined ? regions : { ...regions,
    root: typeof children === 'function' ? children : () => children }
  return <Regions.Provider value={overrides ?? {}}>
    <ModelTable key={model} model={model} showHeading initialPageSize={pageSize} />
  </Regions.Provider>
}

function DetailRoot({ model, id, children, regions }: Detail) {
  const body = children ?? regions?.root
  const manual = body !== undefined
  const overrides: ViewRegions = {
    ...(manual && { header: () => null, toolbar: () => null }), ...regions,
  }
  return <Regions.Provider value={overrides}>
    <Composition.Provider value={typeof body === 'function' ? body({ renderDefault: () => <Fields /> }) : body}>
      <ModelForm model={model} id={id} />
    </Composition.Provider>
  </Regions.Provider>
}

export const ListView = Object.assign(function ListView(props: List) {
  return <Page><ListRoot {...props} /></Page>
}, { Root: ListRoot })

export const DetailView = Object.assign(function DetailView(props: Detail) {
  return <Page className="gap-y-3 sm:gap-y-3"><DetailRoot {...props} /></Page>
}, { Root: DetailRoot })
