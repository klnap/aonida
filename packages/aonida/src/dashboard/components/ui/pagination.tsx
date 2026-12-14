import { Icon } from './icon.js'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { icons } from '../icons.js'
import { cn } from 'tailwind-variants/merge'
import { Button } from './button.js'

function Pagination({ className, ...props }: React.ComponentProps<'nav'>) {
  const { t } = useTranslation('dashboard')
  return <nav role="navigation" aria-label={t('common.pagination.label')} data-slot="pagination" className={cn('mx-auto flex w-full justify-center', className)} {...props} />
}
function PaginationContent({ className, ...props }: React.ComponentProps<'ul'>) {
  return <ul data-slot="pagination-content" className={cn('flex items-center gap-1', className)} {...props} />
}
function PaginationItem({ ...props }: React.ComponentProps<'li'>) {
  return <li data-slot="pagination-item" {...props} />
}

type PaginationLinkProps = { isActive?: boolean } & Pick<React.ComponentProps<typeof Button>, 'size'> & React.ComponentProps<'a'>
function PaginationLink({ className, isActive, size = 'icon', ...props }: PaginationLinkProps) {
  return <Button nativeButton={false} variant={isActive ? "secondary" : "ghost"} size={size} className={cn(className)}
    render={<a aria-current={isActive ? 'page' : undefined} data-slot="pagination-link" data-active={isActive} {...props} />} />
}
function PaginationPrevious({ className, text, ...props }: React.ComponentProps<typeof PaginationLink> & { text?: string }) {
  const { t } = useTranslation('dashboard')
  return <PaginationLink aria-label={t('common.pagination.previous')} size="default" className={cn('pl-1.5!', className)} {...props}>
    <Icon icon={icons.control.left} data-icon="inline-start" className="rtl:-scale-x-100" /><span className="hidden sm:block">{text ?? t('common.actions.previous')}</span>
  </PaginationLink>
}
function PaginationNext({ className, text, ...props }: React.ComponentProps<typeof PaginationLink> & { text?: string }) {
  const { t } = useTranslation('dashboard')
  return <PaginationLink aria-label={t('common.pagination.next')} size="default" className={cn('pr-1.5!', className)} {...props}>
    <span className="hidden sm:block">{text ?? t('common.actions.next')}</span><Icon icon={icons.control.right} data-icon="inline-end" className="rtl:-scale-x-100" />
  </PaginationLink>
}
function PaginationEllipsis({ className, ...props }: React.ComponentProps<'span'>) {
  const { t } = useTranslation('dashboard')
  return <span aria-hidden data-slot="pagination-ellipsis" className={cn('flex size-8 items-center justify-center [&_svg:not([class*=\'size-\'])]:size-4', className)} {...props}>
    <Icon icon={icons.control.menu} /><span className="sr-only">{t('common.pagination.more')}</span>
  </span>
}

export { Pagination, PaginationContent, PaginationItem, PaginationLink, PaginationPrevious, PaginationNext, PaginationEllipsis }
