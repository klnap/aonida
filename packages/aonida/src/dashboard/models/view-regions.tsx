import { createContext, useContext, type ReactNode } from 'react'

type Region = 'header' | 'toolbar' | 'content' | 'pagination' | 'loading' | 'error' | 'empty' | 'root'
export type RenderRegion = (props: { renderDefault(): ReactNode }) => ReactNode
export type ViewRegions = Partial<Record<Region, RenderRegion>>
export const Regions = createContext<ViewRegions>({})

export function ViewRegion({ name, children }: { name: Region; children: ReactNode }) {
  const render = useContext(Regions)[name]
  if (!render) return children
  return render({ renderDefault: () => children })
}
