import { IconButton } from "./button.js"
import { Icon } from './icon.js'
import { Dialog } from "@base-ui/react/dialog";
import { icons } from '../icons.js'
import { cn } from "tailwind-variants/merge";
import { isValidElement } from "react";
import type { ComponentProps, ReactElement, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "./button.js";
import { Kbd } from "./kbd.js";
import { ScrollArea } from "./scroll-area.js";
import { Dialog as ShadcnDialog, DialogClose, DialogDescription, DialogOverlay, DialogPortal, DialogTitle, DialogTrigger } from "./dialog.js";

type FocusLifecycleHandler = (event: Event) => void;
type KeyLifecycleHandler = (event: React.KeyboardEvent<HTMLDivElement>) => void;

type FocusModalContentProps = ComponentProps<typeof Dialog.Popup> & {
  onCloseAutoFocus?: FocusLifecycleHandler | undefined;
  onOpenAutoFocus?: FocusLifecycleHandler | undefined;
  onEscapeKeyDown?: KeyLifecycleHandler | undefined;
};

function focusEventHandler(
  handler: FocusLifecycleHandler | undefined,
  defaultBehavior: boolean,
) {
  if (!handler) return undefined;
  return () => {
    const event = new Event("focus", { cancelable: true });
    handler(event);
    return event.defaultPrevented ? false : defaultBehavior;
  };
}

function FocusModalRoot(props: ComponentProps<typeof Dialog.Root>) {
  return <ShadcnDialog modal {...props} />;
}

function FocusModalContent({
  children,
  className,
  finalFocus,
  initialFocus,
  onCloseAutoFocus,
  onOpenAutoFocus,
  onEscapeKeyDown,
  onKeyDown,
  ...props
}: FocusModalContentProps) {
  return (
    <DialogPortal>
      <DialogOverlay />
      <Dialog.Viewport className="rhea fixed inset-0 z-[61] grid grid-cols-1 grid-rows-1 overflow-hidden [--focus-modal-inset:0px] sm:[--focus-modal-inset:0.5rem]
        pt-[max(var(--focus-modal-inset),env(safe-area-inset-top))]
        pr-[max(var(--focus-modal-inset),env(safe-area-inset-right))]
        pb-[max(var(--focus-modal-inset),env(safe-area-inset-bottom))]
        pl-[max(var(--focus-modal-inset),env(safe-area-inset-left))]">
        <Dialog.Popup
          {...props}
          data-slot="focus-modal"
          initialFocus={
            focusEventHandler(onOpenAutoFocus, true) ?? initialFocus
          }
          finalFocus={focusEventHandler(onCloseAutoFocus, true) ?? finalFocus}
          onKeyDown={(event) => {
            onKeyDown?.(event);
            if (event.key === "Escape") {
              if (
                event.nativeEvent.isComposing ||
                event.nativeEvent.keyCode === 229
              ) {
                event.preventBaseUIHandler();
                return;
              }
              onEscapeKeyDown?.(event);
              if (event.defaultPrevented) event.preventBaseUIHandler();
            }
          }}
          className={cn(
            "flex min-h-0 min-w-0 flex-col overflow-hidden bg-ui-bg-base text-sm text-ui-fg-base border border-ui-border-base shadow-elevation-modal duration-100 outline-none sm:rounded-lg data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
            className,
          )}
        >
          {children}
        </Dialog.Popup>
      </Dialog.Viewport>
    </DialogPortal>
  );
}

function FocusModalHeader({
  children,
  className,
  ...props
}: ComponentProps<"header">) {
  const { t } = useTranslation("dashboard");
  return (
    <header
      {...props}
      data-slot="focus-modal-header"
      className={cn(
        "flex min-h-16 shrink-0 items-center justify-between gap-4 border-b border-ui-border-base bg-ui-bg-base px-4 py-3 rtl:flex-row-reverse",
        className,
      )}
    >
      <div className="min-w-0 flex-1 text-left">{children}</div>
      <div className="flex shrink-0 items-center gap-2 rtl:flex-row-reverse">
        <Kbd aria-hidden="true">{t("productivity.escapeKey")}</Kbd>
        <DialogClose
          render={
            <IconButton
              type="button"
              variant="ghost"
              size="small"
              aria-label={t("common.actions.close")}
              aria-keyshortcuts="Escape"
            />
          }
        >
          <Icon icon={icons.control.close} />
        </DialogClose>
      </div>
    </header>
  );
}

function FocusModalTitle({
  children,
  asChild,
  ...props
}: ComponentProps<typeof Dialog.Title> & { asChild?: boolean }) {
  return (
    <DialogTitle
      {...props}
      data-slot="dialog-title"
      {...(asChild && isValidElement(children)
        ? { render: children as ReactElement }
        : {})}
    >
      {asChild ? undefined : children}
    </DialogTitle>
  );
}

function FocusModalDescription({
  children,
  asChild,
  ...props
}: ComponentProps<typeof Dialog.Description> & { asChild?: boolean }) {
  return (
    <DialogDescription
      {...props}
      {...(asChild && isValidElement(children)
        ? { render: children as ReactElement }
        : {})}
    >
      {asChild ? undefined : children}
    </DialogDescription>
  );
}

function FocusModalBody({
  children,
  className,
  scrollArea = true,
  ...props
}: ComponentProps<"div"> & { scrollArea?: boolean }) {
  if (!scrollArea) {
    return <div {...props} data-slot="focus-modal-body"
      className={cn("min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain", className)}>{children}</div>;
  }
  return (
    <ScrollArea {...props} data-slot="focus-modal-body" className="flex-1"
      viewportProps={{ className: "overscroll-contain" }}
      contentClassName={cn("min-h-full", className)}
    >
      {children}
    </ScrollArea>
  );
}

function FocusModalFooter({
  children,
  className,
  ...props
}: ComponentProps<"footer">) {
  return (
    <footer
      {...props}
      data-slot="focus-modal-footer"
      className={cn(
        "flex min-h-16 shrink-0 flex-wrap items-center justify-end gap-2 border-t border-ui-border-base bg-ui-bg-base px-4 py-3",
        className,
      )}
    >
      {children}
    </footer>
  );
}

type AsChildButtonProps = { asChild?: boolean; children?: ReactNode } & Omit<
  ComponentProps<typeof Dialog.Trigger>,
  "children" | "render"
>;
function FocusModalTrigger({
  asChild,
  children,
  ...props
}: AsChildButtonProps) {
  return (
    <DialogTrigger
      {...props}
      {...(asChild && isValidElement(children)
        ? { render: children as ReactElement }
        : {})}
    >
      {asChild ? undefined : children}
    </DialogTrigger>
  );
}

type CloseProps = { asChild?: boolean; children?: ReactNode } & Omit<
  ComponentProps<typeof Dialog.Close>,
  "children" | "render"
>;
function FocusModalClose({ asChild, children, ...props }: CloseProps) {
  return (
    <DialogClose
      {...props}
      {...(asChild && isValidElement(children)
        ? { render: children as ReactElement }
        : {})}
    >
      {asChild ? undefined : children}
    </DialogClose>
  );
}

export const FocusModal = Object.assign(FocusModalRoot, {
  Root: FocusModalRoot,
  Trigger: FocusModalTrigger,
  Content: FocusModalContent,
  Header: FocusModalHeader,
  Title: FocusModalTitle,
  Description: FocusModalDescription,
  Body: FocusModalBody,
  Footer: FocusModalFooter,
  Close: FocusModalClose,
});
