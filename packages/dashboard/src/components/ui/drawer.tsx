import { Dialog } from '@base-ui/react/dialog'
import { IconX } from '@tabler/icons-react'
import { cn } from 'cn'
import { isValidElement } from 'react'
import type { ComponentProps, ReactElement, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from './button.js'

type LifecycleHandler = (event: Event) => void
type DrawerContentProps = ComponentProps<typeof Dialog.Popup> & {
  onCloseAutoFocus?: LifecycleHandler | undefined
  onOpenAutoFocus?: LifecycleHandler | undefined
  onEscapeKeyDown?: ((event: React.KeyboardEvent<HTMLDivElement>) => void) | undefined
}

function focusEventHandler(handler: LifecycleHandler | undefined) {
  if (!handler) return undefined
  return () => {
    const event = new Event('focus', { cancelable: true })
    handler(event)
    return event.defaultPrevented ? false : true
  }
}

function DrawerRoot(props: ComponentProps<typeof Dialog.Root>) {
  return <Dialog.Root modal {...props} />
}

function DrawerContent({
  children,
  className,
  finalFocus,
  initialFocus,
  onCloseAutoFocus,
  onOpenAutoFocus,
  onEscapeKeyDown,
  onKeyDown,
  ...props
}: DrawerContentProps) {
  return <Dialog.Portal>
    <Dialog.Backdrop className="fixed inset-0 z-[60] bg-black/40 transition-opacity duration-150 data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none" />
    <Dialog.Viewport className="rhea fixed inset-0 z-[61]">
      <Dialog.Popup
        {...props}
        data-slot="drawer"
        initialFocus={focusEventHandler(onOpenAutoFocus) ?? initialFocus}
        finalFocus={focusEventHandler(onCloseAutoFocus) ?? finalFocus}
        onKeyDown={event => {
          onKeyDown?.(event)
          if (event.key === 'Escape') {
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
              event.preventBaseUIHandler()
              return
            }
            onEscapeKeyDown?.(event)
            if (event.defaultPrevented) event.preventBaseUIHandler()
          }
        }}
        className={cn(
          'absolute inset-y-0 end-0 flex w-[min(100vw,28rem)] max-w-full flex-col overflow-hidden border-s border-border bg-background text-foreground shadow-xl outline-none corner-smooth transition-[opacity,transform] duration-150 data-starting-style:opacity-0 data-ending-style:opacity-0 ltr:data-starting-style:translate-x-[2%] ltr:data-ending-style:translate-x-[2%] rtl:data-starting-style:-translate-x-[2%] rtl:data-ending-style:-translate-x-[2%] motion-reduce:transition-none',
          className,
        )}
      >
        {children}
      </Dialog.Popup>
    </Dialog.Viewport>
  </Dialog.Portal>
}

function DrawerHeader({ children, className, ...props }: ComponentProps<'header'>) {
  const { t } = useTranslation('dashboard')
  return <header {...props} data-slot="drawer-header" className={cn(
    'flex shrink-0 items-start justify-between gap-4 border-b border-border bg-background px-4 py-3 text-start',
    className,
  )}>
    <div className="min-w-0 flex-1">{children}</div>
    <Dialog.Close render={<Button type="button" variant="ghost" size="icon-sm" aria-label={t('common.actions.close')} />}>
      <IconX aria-hidden="true" />
    </Dialog.Close>
  </header>
}

function DrawerTitle({ children, ...props }: ComponentProps<typeof Dialog.Title>) {
  return <Dialog.Title {...props} data-slot="dialog-title">{children}</Dialog.Title>
}

function DrawerDescription({ children, ...props }: ComponentProps<typeof Dialog.Description>) {
  return <Dialog.Description {...props}>{children}</Dialog.Description>
}

function DrawerBody({ children, className, ...props }: ComponentProps<'div'>) {
  return <div {...props} data-slot="drawer-body" className={cn('min-h-0 flex-1 overflow-auto overscroll-contain px-4 py-3', className)}>{children}</div>
}

function DrawerFooter({ children, className, ...props }: ComponentProps<'footer'>) {
  return <footer {...props} data-slot="drawer-footer" className={cn('flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border bg-background px-4 py-3', className)}>{children}</footer>
}

type AsChildButtonProps = { asChild?: boolean; children?: ReactNode } & Omit<ComponentProps<typeof Dialog.Trigger>, 'children' | 'render'>
function DrawerTrigger({ asChild, children, ...props }: AsChildButtonProps) {
  return <Dialog.Trigger {...props} {...(asChild && isValidElement(children) ? { render: children as ReactElement } : {})}>
    {asChild ? undefined : children}
  </Dialog.Trigger>
}

type CloseProps = { asChild?: boolean; children?: ReactNode } & Omit<ComponentProps<typeof Dialog.Close>, 'children' | 'render'>
function DrawerClose({ asChild, children, ...props }: CloseProps) {
  return <Dialog.Close {...props} {...(asChild && isValidElement(children) ? { render: children as ReactElement } : {})}>
    {asChild ? undefined : children}
  </Dialog.Close>
}

export const Drawer = Object.assign(DrawerRoot, {
  Root: DrawerRoot,
  Trigger: DrawerTrigger,
  Content: DrawerContent,
  Header: DrawerHeader,
  Title: DrawerTitle,
  Description: DrawerDescription,
  Body: DrawerBody,
  Footer: DrawerFooter,
  Close: DrawerClose,
})
