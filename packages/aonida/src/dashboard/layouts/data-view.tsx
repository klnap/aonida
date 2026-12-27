import { useLayoutEffect, useRef } from 'react'
import type { ComponentProps } from 'react'
import { cn } from 'tailwind-variants/merge'

function Root({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="data-view" className={cn('flex min-h-0 min-w-0 grow flex-col', className)} {...props} />
}

function Toolbar({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="data-view-toolbar" className={cn(
    'flex min-w-0 flex-wrap items-center justify-between gap-2 empty:hidden py-2',
    className,
  )} {...props} />
}

function Content({ className, ...props }: ComponentProps<'div'>) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const content = ref.current
    const viewport = content?.closest('[data-scroll-restoration-id="dashboard-main"]')
    if (!content || !viewport) return
    let frame = 0
    const update = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const tableViewport = content.querySelector('[data-slot="table-container"]')
        if (!tableViewport) return
        const offset = Math.max(0, viewport.getBoundingClientRect().top - tableViewport.getBoundingClientRect().top)
        content.style.setProperty('--data-view-header-offset', `${offset}px`)
      })
    }
    const resize = new ResizeObserver(update)
    resize.observe(content)
    resize.observe(viewport)
    viewport.addEventListener('scroll', update, { passive: true })
    update()
    return () => {
      resize.disconnect()
      viewport.removeEventListener('scroll', update)
      cancelAnimationFrame(frame)
    }
  }, [])

  return <div ref={ref} data-slot="data-view-content"
    className={cn('min-w-0 grow [&_[data-slot=table-header]]:top-[var(--data-view-header-offset,0px)]', className)} {...props} />
}

function Footer({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="data-view-footer" className={cn(
    'sticky bottom-0 z-20 mt-auto min-w-0 empty:hidden bg-ui-bg-subtle pb-[env(safe-area-inset-bottom)]',
    className,
  )} {...props} />
}

export const DataView = Object.assign(Root, { Toolbar, Content, Footer })
