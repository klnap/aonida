"use client"

// Adapted from the shadcn Base UI Rhea registry. MIT, see SHADCN-LICENSE.txt.

import * as React from "react"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { cn } from "cn"

import { Button } from "./button.js"
import { Kbd } from "./kbd.js"
import { ScrollArea } from "./scroll-area.js"
import { icons } from '../icons.js'
import { useTranslation } from "react-i18next"

const ModalDialogContext = React.createContext(true)

function Dialog({ modal = true, ...props }: DialogPrimitive.Root.Props) {
  return <ModalDialogContext.Provider value={modal === true}>
    <DialogPrimitive.Root data-slot="dialog" modal={modal} {...props} />
  </ModalDialogContext.Provider>
}

function DialogTrigger({ ...props }: DialogPrimitive.Trigger.Props) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({ ...props }: DialogPrimitive.Portal.Props) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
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
        "fixed inset-0 isolate z-[60] duration-100 motion-reduce:animate-none data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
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
            "relative flex max-h-full min-w-0 w-full max-w-md flex-col overflow-clip rounded-lg bg-popover text-sm text-popover-foreground shadow-modal ring-1 ring-border duration-100 outline-none motion-reduce:animate-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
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
      className={cn("flex shrink-0 flex-col gap-3 border-b border-border px-6 pt-6 pb-3 last:border-b-0 last:pb-6", className)} {...props}>
      <div className="flex items-start gap-3 rtl:flex-row-reverse">
        <div className="flex min-w-0 flex-1 flex-col justify-center gap-2 self-center">{children}</div>
        <div className="flex shrink-0 items-center gap-2 self-center rtl:flex-row-reverse">
          <Kbd aria-hidden="true">{t("productivity.escapeKey")}</Kbd>
          <DialogClose render={
            <Button type="button" variant="ghost" size="icon-sm"
              aria-label={t("common.actions.close")} aria-keyshortcuts="Escape" />
          }>
            <icons.control.close aria-hidden="true" />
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
      padding && "py-3 ps-6 pe-[calc(--spacing(6)-var(--scroll-area-gutter))] group-first/dialog-body:pt-6 group-last/dialog-body:pb-6",
      contentClassName,
    )} />
}

function DialogFooter({ className, children, ...props }: React.ComponentProps<"footer">) {
  if (!React.Children.toArray(children).length) return null

  return (
    <footer data-slot="dialog-footer"
      className={cn("flex shrink-0 flex-wrap items-center justify-end gap-2.5 border-t border-border px-6 pt-3 pb-6", className)}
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
        "cn-font-heading text-base leading-none font-medium",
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
        "text-sm leading-relaxed text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className
      )}
      {...props}
    />
  )
}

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
