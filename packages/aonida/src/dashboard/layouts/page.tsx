import { Toolbar } from '../components/toolbar.js'
// Layout geometry adapted from Medusa v2.23.1. See MEDUSA-LICENSE.txt.
import { useContext } from 'react'
import { DetailState, ListState } from '../models/view-state.js'
import type { ComponentProps, ReactNode } from 'react'
import { cn as clx } from 'tailwind-variants/merge'
import { Heading, Text } from '../components/ui/typography.js'

function Root({ children, className, layout = 'single-column', ...props }: ComponentProps<'div'> & { layout?: 'single-column' | 'two-column' }) {
  return <div {...props} className={clx(
    'flex w-full min-w-0 flex-col gap-y-5 sm:gap-y-6',
    layout === 'two-column' && 'items-start gap-x-6 xl:grid xl:grid-cols-[minmax(0,1fr)_440px]',
    className,
  )}>{children}</div>
}

function Main({ className, ...props }: ComponentProps<'div'>) {
  return <div {...props} className={clx('flex w-full min-w-0 flex-col gap-y-5 sm:gap-y-6', className)} />
}

function Body({ className, ...props }: ComponentProps<'div'>) {
  return <div {...props} className={clx(
    'flex w-full min-w-0 flex-col gap-5 sm:gap-6 xl:has-[>[data-page-aside]:not(:empty)]:grid xl:has-[>[data-page-aside]:not(:empty)]:grid-cols-[minmax(0,1fr)_minmax(18rem,27.5rem)] xl:items-start',
    className,
  )} />
}

function HeadingGroup({ className, ...props }: ComponentProps<'div'>) {
  return <div {...props} className={clx('min-w-0 flex-1 wrap-anywhere empty:hidden',className)} />
}

function PageToolbar({ className, ...props }: ComponentProps<typeof Toolbar>) {
  return <Toolbar {...props} className={clx('w-full basis-full empty:hidden',className)} />
}

function Sidebar({ className, ...props }: ComponentProps<'aside'>) {
  return <aside data-page-aside="" {...props} className={clx('flex w-full min-w-0 flex-col gap-y-5 empty:hidden sm:gap-y-6', className)} />
}

function Header({ title, subtitle, titleActions, actions, children, className, ...props }: Omit<ComponentProps<'header'>, 'title'> & { title?: string; subtitle?: string | undefined; titleActions?: ReactNode; actions?: ReactNode }) {
  return <header {...props} className={clx("flex flex-wrap items-start justify-between gap-x-6 gap-y-3 py-2", className)}>
    {children}
    {title !== undefined && <>
    <div className="min-w-0 flex-1 wrap-anywhere">
      {titleActions ? <div className="flex min-w-0 items-center gap-2">
        <Heading level="h1" className="min-w-0 wrap-anywhere">{title}</Heading>
        <div className="shrink-0">{titleActions}</div>
      </div> : <Heading level="h1">{title}</Heading>}
      {subtitle && <Text size="small" className="mt-1.5 text-ui-fg-subtle">{subtitle}</Text>}
    </div>
    {actions && <Actions>{actions}</Actions>}
    </>}
  </header>
}

function Actions({ className, ...props }: ComponentProps<'div'>) {
  return <Toolbar className={clx("empty:hidden",className)} {...props} />
}
function PageTitle(props: Omit<ComponentProps<typeof Heading>, 'level'>) {
  const list = useContext(ListState)
  const detail = useContext(DetailState)
  const title = detail ? detail.title ?? detail.model.label : list?.model.labels?.plural ?? list?.model.label
  return <Heading level="h1" {...props}>{props.children ?? title}</Heading>
}
function Description({ className, ...props }: ComponentProps<'p'>) {
  return <Text {...props} size="small" className={clx('mt-1.5 text-ui-fg-subtle empty:hidden', className)} />
}
function Breadcrumbs(props: ComponentProps<'nav'>) { return <nav {...props} /> }
function SectionTitle(props: Omit<ComponentProps<typeof Heading>, 'level'>) { return <Heading level="h2" {...props} /> }
function SectionRow({ className, ...props }: ComponentProps<'div'>) {
  return <div className={clx('flex min-w-0 items-center justify-between gap-3', className)} {...props} />
}

export const PageHeading = Header
export const Page = Object.assign(Root, { Root, Header: Object.assign(Header, { Title: PageTitle, Actions, Description, Breadcrumbs }), Heading: HeadingGroup, Title: PageTitle, Description, Actions, Toolbar: PageToolbar, Content: Main, Body, Main, Aside: Sidebar, Sidebar })

function SectionRoot({ className, ...props }: ComponentProps<'section'>) {
  return <section data-slot="section" className={clx('min-w-0 rounded-lg border border-ui-border-base bg-ui-bg-base', className)} {...props} />
}
function SectionHeader({ className, ...props }: ComponentProps<'header'>) {
  return <header className={clx('flex flex-wrap items-start justify-between gap-3 border-b border-ui-border-base px-4 py-4 sm:px-6',className)} {...props} />
}
function SectionBody({ className, ...props }: ComponentProps<'div'>) {
  return <div className={clx('min-w-0 px-4 py-4 sm:px-6',className)} {...props} />
}
export const Section = Object.assign(SectionRoot,{ Header: SectionHeader, Title: SectionTitle, Description, Actions, Content: SectionBody, Body: SectionBody, Row: SectionRow })
