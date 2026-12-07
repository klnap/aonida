// Layout geometry adapted from Medusa v2.23.1. See MEDUSA-LICENSE.txt.
import type { PropsWithChildren } from 'react'
import { clx } from '@medusajs/ui'

function Root({ children, layout = 'single-column' }: PropsWithChildren<{ layout?: 'single-column' | 'two-column' }>) {
  return <div className={clx(
    'flex w-full min-w-0 flex-col gap-y-3',
    layout === 'two-column' && 'items-start gap-x-4 xl:grid xl:grid-cols-[minmax(0,1fr)_440px]',
  )}>{children}</div>
}

function Main({ children }: PropsWithChildren) {
  return <div className="flex w-full min-w-0 flex-col gap-y-3">{children}</div>
}

function Sidebar({ children }: PropsWithChildren) {
  return <aside className="flex w-full min-w-0 flex-col gap-y-3">{children}</aside>
}

export const Page = Object.assign(Root, { Main, Sidebar })
