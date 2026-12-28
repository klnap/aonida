import { IconButton } from "./button.js"
"use client"

// Adapted from the shadcn Base UI Rhea registry. MIT, see SHADCN-LICENSE.txt.

import { Icon } from './icon.js'
import * as React from "react"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { cn } from "tailwind-variants/merge"

import { Kbd } from "./kbd.js"
import { ScrollArea } from "./scroll-area.js"
import { icons } from '../icons.js'
import { useTranslation } from "react-i18next"
import { useDashboardPortalContainer } from '../../layouts/branding.js'

const ModalDialogContext = React.createContext(true)

function DialogRoot({ modal = true, ...props }: DialogPrimitive.Root.Props) {
  return <ModalDialogContext.Provider value={modal === true}>
    <DialogPrimitive.Root data-slot="dialog" modal={modal} {...props} />
  </ModalDialogContext.Provider>
}

function DialogTrigger({ ...props }: DialogPrimitive.Trigger.Props) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({ ...props }: DialogPrimitive.Portal.Props) {
  const container = useDashboardPortalContainer()
  return <DialogPrimitive.Portal data-slot="dialog-portal" container={container ?? undefined} {...props} />
}

function DialogClose({ ...props }: DialogPrimitive.Close.Props) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

function DialogOverlay({
  className,
  ...props
}: DialogPrimitive.Backdrop.Props) {
  if (!React.useContext(ModalDialogContext)) return null

  return (
    <DialogPrimitive.Backdrop
      data-slot="dialog-overlay"
      data-modal-backdrop=""
      className={cn(
        "modal-motion fixed inset-0 isolate z-[60]",
        className
      )}
      {...props}
    />
  )
}

function DialogContent({
  className,
  children,
  viewportClassName,
  ...props
}: DialogPrimitive.Popup.Props & {
  viewportClassName?: string
}) {
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Viewport className={cn(
        "rhea fixed inset-0 z-[61] grid grid-rows-[minmax(0,1fr)] place-items-center overflow-clip p-4",
        viewportClassName,
      )}>
        <DialogPrimitive.Popup
          data-slot="dialog-content"
          className={cn(
            "relative flex max-h-full min-w-0 w-full max-w-md flex-col overflow-clip rounded-lg bg-ui-bg-base text-sm text-ui-fg-base shadow-elevation-modal modal-motion ring-1 ring-ui-border-base outline-none",
            className,
          )}
          {...props}
        >
          {children}
        </DialogPrimitive.Popup>
      </DialogPrimitive.Viewport>
    </DialogPortal>
  )
}

function DialogHeader({
  className,
  children,
  ...props
}: React.ComponentProps<"header">) {
  const { t } = useTranslation("dashboard")
  return (
    <header data-slot="dialog-header"
      className={cn("flex shrink-0 flex-col gap-3 border-b border-ui-border-base px-6 pt-6 pb-3 last:border-b-0 last:pb-6", className)} {...props}>
      <div className="flex items-start gap-3 rtl:flex-row-reverse">
        <div className="flex min-w-0 flex-1 flex-col justify-center gap-2 self-center">{children}</div>
        <div className="flex shrink-0 items-center gap-2 self-center rtl:flex-row-reverse">
          <Kbd aria-hidden="true">{t("productivity.escapeKey")}</Kbd>
          <DialogClose render={
            <IconButton type="button" variant="ghost" size="small"
              aria-label={t("common.actions.close")} aria-keyshortcuts="Escape" />
          }>
            <Icon icon={icons.control.close} />
          </DialogClose>
        </div>
      </div>
    </header>
  )
}

function DialogBody({
  className,
  padding = true,
  viewportProps,
  contentClassName,
  ...props
}: React.ComponentProps<typeof ScrollArea> & { padding?: boolean }) {
  return <ScrollArea {...props} data-slot="dialog-body" className={cn("group/dialog-body flex-auto", className)}
    viewportProps={{ ...viewportProps, className: cn("overscroll-contain", viewportProps?.className) }}
    contentClassName={cn(
      padding && "px-6 py-3 group-first/dialog-body:pt-6 group-last/dialog-body:pb-6",
      contentClassName,
    )} />
}

function DialogFooter({ className, children, ...props }: React.ComponentProps<"footer">) {
  if (!React.Children.toArray(children).length) return null

  return (
    <footer data-slot="dialog-footer"
      className={cn("flex shrink-0 flex-wrap items-center justify-end gap-2.5 border-t border-ui-border-base px-6 pt-3 pb-6", className)}
      {...props}>
      {children}
    </footer>
  )
}

function DialogTitle({ className, ...props }: DialogPrimitive.Title.Props) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(
        "h3-core",
        className
      )}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: DialogPrimitive.Description.Props) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        "text-sm leading-relaxed text-ui-fg-subtle *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-ui-fg-base",
        className
      )}
      {...props}
    />
  )
}

const Dialog = Object.assign(DialogRoot, {
  Trigger: DialogTrigger,
  Content: DialogContent,
  Header: DialogHeader,
  Title: DialogTitle,
  Description: DialogDescription,
  Body: DialogBody,
  Footer: DialogFooter,
  Close: DialogClose,
})

export {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
