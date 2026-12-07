import { Dialog } from "@base-ui/react/dialog";
import { IconX } from "@tabler/icons-react";
import { cn } from "cn";
import { isValidElement } from "react";
import type { ComponentProps, ReactElement, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "./button.js";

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
  return <Dialog.Root modal {...props} />;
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
    <Dialog.Portal>
      <Dialog.Backdrop className="fixed inset-0 isolate z-[60] bg-black/30 duration-100 supports-backdrop-filter:backdrop-blur-sm data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0" />
      <Dialog.Viewport className="rhea fixed inset-0 z-[61] flex items-center justify-center overflow-y-auto overscroll-contain p-2 sm:p-5">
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
            "flex max-h-[calc(100dvh-1rem)] w-[min(100%,56rem)] flex-col overflow-hidden rounded-[min(var(--radius-4xl),24px)] bg-popover text-sm text-popover-foreground shadow-xl ring-1 ring-foreground/5 duration-100 outline-none sm:max-h-[calc(100dvh-2.5rem)] dark:ring-foreground/10 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
            className,
          )}
        >
          {children}
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Portal>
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
        "flex shrink-0 items-center justify-between gap-4 border-b border-border bg-popover px-5 py-3 text-start",
        className,
      )}
    >
      <div className="min-w-0 flex-1">{children}</div>
      <Dialog.Close
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t("common.actions.close")}
          />
        }
      >
        <IconX aria-hidden="true" />
      </Dialog.Close>
    </header>
  );
}

function FocusModalTitle({
  children,
  asChild,
  ...props
}: ComponentProps<typeof Dialog.Title> & { asChild?: boolean }) {
  return (
    <Dialog.Title
      {...props}
      data-slot="dialog-title"
      {...(asChild && isValidElement(children)
        ? { render: children as ReactElement }
        : {})}
    >
      {asChild ? undefined : children}
    </Dialog.Title>
  );
}

function FocusModalDescription({
  children,
  asChild,
  ...props
}: ComponentProps<typeof Dialog.Description> & { asChild?: boolean }) {
  return (
    <Dialog.Description
      {...props}
      {...(asChild && isValidElement(children)
        ? { render: children as ReactElement }
        : {})}
    >
      {asChild ? undefined : children}
    </Dialog.Description>
  );
}

function FocusModalBody({
  children,
  className,
  ...props
}: ComponentProps<"div">) {
  return (
    <div
      {...props}
      data-slot="focus-modal-body"
      className={cn(
        "min-h-0 flex-1 overflow-auto overscroll-contain",
        className,
      )}
    >
      {children}
    </div>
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
        "flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border bg-popover px-5 py-3",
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
    <Dialog.Trigger
      {...props}
      {...(asChild && isValidElement(children)
        ? { render: children as ReactElement }
        : {})}
    >
      {asChild ? undefined : children}
    </Dialog.Trigger>
  );
}

type CloseProps = { asChild?: boolean; children?: ReactNode } & Omit<
  ComponentProps<typeof Dialog.Close>,
  "children" | "render"
>;
function FocusModalClose({ asChild, children, ...props }: CloseProps) {
  return (
    <Dialog.Close
      {...props}
      {...(asChild && isValidElement(children)
        ? { render: children as ReactElement }
        : {})}
    >
      {asChild ? undefined : children}
    </Dialog.Close>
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
