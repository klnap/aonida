import { Toolbar } from '../components/toolbar.js'
// Layout geometry adapted from Medusa v2.23.1. See MEDUSA-LICENSE.txt.
import { useContext } from 'react'
import { DetailState, ListState } from '../models/view-state.js'
import type { ComponentProps } from 'react'
import { cn as clx } from 'tailwind-variants/merge'
import { Heading, Text } from '../components/ui/typography.js'

function Root({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="page" {...props} className={clx(
    'flex w-full min-h-0 min-w-0 flex-col gap-3',
    className,
  )} />
}

function Main({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="page-main" {...props} className={clx('flex min-h-0 min-w-0 flex-col gap-3', className)} />
}

function Aside({ className, ...props }: ComponentProps<'aside'>) {
  return <aside data-slot="page-aside" {...props} className={clx(
    'flex min-w-0 flex-col gap-3 border-ui-border-base', className,
  )} />
}

function PageToolbar({ className, ...props }: ComponentProps<'section'>) {
  return <section data-slot="page-toolbar" {...props} className={clx(
    'sticky top-[var(--workspace-header-height,0px)] z-10 flex min-h-8 min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-ui-border-base bg-ui-bg-base py-2', className,
  )} />
}

function Header({ className, ...props }: ComponentProps<'header'>) {
  return <header {...props} className={clx('flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 py-1 wrap-anywhere', className)} />
}

function Actions({ className, ...props }: ComponentProps<'div'>) {
  return <Toolbar className={clx('ms-auto justify-end empty:hidden', className)} {...props} />
}
function PageTitle(props: Omit<ComponentProps<typeof Heading>, 'level'>) {
  const list = useContext(ListState)
  const detail = useContext(DetailState)
  const title = detail ? detail.title ?? detail.model.label : list?.model.labels?.plural ?? list?.model.label
  return <Heading level="h1" {...props}>{props.children ?? title}</Heading>
}
function Description({ className, children, ...props }: ComponentProps<typeof Text>) {
  return children == null ? null : <Text size="small" {...props} className={clx('mt-1 text-ui-fg-subtle', className)}>{children}</Text>
}
function Breadcrumbs(props: ComponentProps<'nav'>) { return <nav {...props} /> }
function Footer(props: ComponentProps<'footer'>) { return <footer {...props} /> }
function SectionTitle(props: Omit<ComponentProps<typeof Heading>, 'level'>) { return <Heading level="h2" {...props} /> }
function SectionRow({ className, ...props }: ComponentProps<'div'>) {
  return <div className={clx('flex min-w-0 items-center justify-between gap-3', className)} {...props} />
}

export const Page = Object.assign(Root, {
  Header, Title: PageTitle, Description, Controls: Actions, Breadcrumbs, Toolbar: PageToolbar, Main, Aside, Footer,
})

function SectionRoot({ className, ...props }: ComponentProps<'section'>) {
  return <section data-slot="section" className={clx('min-w-0 rounded-lg border border-ui-border-base bg-ui-bg-base', className)} {...props} />
}
function SectionHeader({ className, ...props }: ComponentProps<'header'>) {
  return <header className={clx('flex flex-wrap items-start justify-between gap-3 border-b border-ui-border-base px-3 py-3',className)} {...props} />
}
function SectionBody({ className, ...props }: ComponentProps<'div'>) {
  return <div className={clx('min-w-0 px-3 py-3',className)} {...props} />
}
export const Section = Object.assign(SectionRoot,{ Header: SectionHeader, Title: SectionTitle, Actions, Body: SectionBody, Row: SectionRow })
