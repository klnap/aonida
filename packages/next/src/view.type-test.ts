import { withPresentation, type PresentationContext } from './index.js'
import type { ReactNode } from 'react'

const Article = withPresentation(({ params, presentation }: {
  params: { slug: string }
  presentation: PresentationContext
}) => presentation.locale ?? params.slug)
const Layout = withPresentation(({ children }: { children: ReactNode; presentation: PresentationContext }) => children)

type Accepts<Props, Input extends Props> = Input
export type PageInput = Accepts<Parameters<typeof Article>[0], { params: Promise<{ slug: string }> }>
export type LayoutInput = Accepts<Parameters<typeof Layout>[0], { children: ReactNode }>
