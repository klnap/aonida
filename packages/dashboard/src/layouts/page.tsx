// Layout geometry adapted from Medusa v2.23.1. See MEDUSA-LICENSE.txt.
import type { ComponentProps, PropsWithChildren, ReactNode } from 'react'
import { cn as clx } from 'cn'
import { Heading, Text } from '../components/ui/typography.js'

function Root({ children, layout = 'single-column' }: PropsWithChildren<{ layout?: 'single-column' | 'two-column' }>) {
  return <div className={clx(
    'flex w-full min-w-0 flex-col gap-y-5 sm:gap-y-6',
    layout === 'two-column' && 'items-start gap-x-6 xl:grid xl:grid-cols-[minmax(0,1fr)_440px]',
  )}>{children}</div>
}

function Main({ children }: PropsWithChildren) {
  return <div className="flex w-full min-w-0 flex-col gap-y-5 sm:gap-y-6">{children}</div>
}

function Sidebar({ children }: PropsWithChildren) {
  return <aside className="flex w-full min-w-0 flex-col gap-y-5 sm:gap-y-6">{children}</aside>
}

function Header({ title, subtitle, titleActions, actions }: { title: string; subtitle?: string | undefined; titleActions?: ReactNode; actions?: ReactNode }) {
  return <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 py-2">
    <div className="min-w-0 flex-1 wrap-anywhere">
      {titleActions ? <div className="flex min-w-0 items-center gap-2">
        <Heading level="h1" className="min-w-0 wrap-anywhere">{title}</Heading>
        <div className="shrink-0">{titleActions}</div>
      </div> : <Heading level="h1">{title}</Heading>}
      {subtitle && <Text size="small" className="mt-1.5 text-muted-foreground">{subtitle}</Text>}
    </div>
    {actions && <div className="flex min-w-0 flex-wrap items-center gap-2">{actions}</div>}
  </header>
}

export const PageHeading = Header
export const Page = Object.assign(Root, { Header, Body: Main, Main, Aside: Sidebar, Sidebar })

function SectionRoot({ className, ...props }: ComponentProps<'section'>) {
  return <section data-slot="section" className={clx('min-w-0 rounded-lg border border-border bg-card', className)} {...props} />
}
function SectionHeader({ className, ...props }: ComponentProps<'header'>) {
  return <header className={clx('flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-4 sm:px-6',className)} {...props} />
}
function SectionBody({ className, ...props }: ComponentProps<'div'>) {
  return <div className={clx('min-w-0 px-4 py-4 sm:px-6',className)} {...props} />
}
export const Section = Object.assign(SectionRoot,{ Header: SectionHeader, Body: SectionBody })
