import * as React from "react";
import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { cn } from "tailwind-variants/merge";
import { useDashboardPortalContainer } from '../../layouts/branding.js'

function PopoverRoot(
  props: React.ComponentProps<typeof PopoverPrimitive.Root>,
) {
  return <PopoverPrimitive.Root data-slot="popover" {...props} />;
}

function PopoverAnchor({
  asChild,
  children,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Trigger> & {
  asChild?: boolean;
}) {
  return (
    <PopoverPrimitive.Trigger
      render={asChild && React.isValidElement(children) ? children : undefined}
      {...props}
      disabled
      nativeButton={false}
    >
      {asChild ? undefined : children}
    </PopoverPrimitive.Trigger>
  );
}

function PopoverClose({
  asChild,
  children,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Close> & {
  asChild?: boolean;
}) {
  return (
    <PopoverPrimitive.Close
      render={asChild && React.isValidElement(children) ? children : undefined}
      {...props}
    >
      {asChild ? undefined : children}
    </PopoverPrimitive.Close>
  );
}

function PopoverTrigger({
  asChild,
  children,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Trigger> & {
  asChild?: boolean;
}) {
  return (
    <PopoverPrimitive.Trigger
      data-slot="popover-trigger"
      render={asChild && React.isValidElement(children) ? children : undefined}
      {...props}
    >
      {asChild ? undefined : children}
    </PopoverPrimitive.Trigger>
  );
}

type PopoverCloseType = Parameters<
  Extract<
    React.ComponentProps<typeof PopoverPrimitive.Popup>["finalFocus"],
    (...args: never[]) => unknown
  >
>[0];
type FocusLifecycleHandler = (event: {
  preventDefault(): void;
  defaultPrevented: boolean;
}) => void;
type PopoverContentProps = React.ComponentProps<typeof PopoverPrimitive.Popup> &
  Pick<
    React.ComponentProps<typeof PopoverPrimitive.Positioner>,
    "align" | "alignOffset" | "side" | "sideOffset"
  > & { onCloseAutoFocus?: FocusLifecycleHandler | undefined };

const PopoverContent = React.forwardRef<HTMLDivElement, PopoverContentProps>(
  (
    {
      className,
      align = "center",
      alignOffset = 0,
      side = "bottom",
      sideOffset = 4,
      onCloseAutoFocus,
      finalFocus,
      ...props
    },
    ref,
  ) => {
    const resolveFinalFocus = React.useCallback(
      (closeType: PopoverCloseType) => {
        let defaultPrevented = false;
        onCloseAutoFocus?.({
          preventDefault: () => {
            defaultPrevented = true;
          },
          get defaultPrevented() {
            return defaultPrevented;
          },
        });
        if (defaultPrevented) return false;
        if (typeof finalFocus === "function") return finalFocus(closeType);
        if (finalFocus && typeof finalFocus === "object")
          return finalFocus.current;
        return finalFocus;
      },
      [finalFocus, onCloseAutoFocus],
    );
    const container = useDashboardPortalContainer()

    return (
      <PopoverPrimitive.Portal container={container ?? undefined}>
        <PopoverPrimitive.Positioner
          align={align}
          alignOffset={alignOffset}
          side={side}
          sideOffset={sideOffset}
          className="isolate z-[65]"
        >
          <PopoverPrimitive.Popup
            ref={ref}
            data-slot="popover-content"
            className={cn(
              "z-[65] flex w-72 origin-(--transform-origin) flex-col gap-4 rounded-md bg-ui-bg-base p-4 text-sm text-ui-fg-base shadow-elevation-flyout ring-1 ring-ui-border-base outline-hidden duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=inline-end]:slide-in-from-left-2 data-[side=inline-start]:slide-in-from-right-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
              className,
            )}
            finalFocus={onCloseAutoFocus ? resolveFinalFocus : finalFocus}
            {...props}
          />
        </PopoverPrimitive.Positioner>
      </PopoverPrimitive.Portal>
    );
  },
);
PopoverContent.displayName = "PopoverContent";

function PopoverHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="popover-header"
      className={cn("flex flex-col gap-1 text-sm", className)}
      {...props}
    />
  );
}

function PopoverTitle({
  className,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Title>) {
  return (
    <PopoverPrimitive.Title
      data-slot="popover-title"
      className={cn("text-base", className)}
      {...props}
    />
  );
}

function PopoverDescription({
  className,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Description>) {
  return (
    <PopoverPrimitive.Description
      data-slot="popover-description"
      className={cn("text-ui-fg-subtle", className)}
      {...props}
    />
  );
}

const Popover = Object.assign(PopoverRoot, {
  Trigger: PopoverTrigger,
  Anchor: PopoverAnchor,
  Close: PopoverClose,
  Content: PopoverContent,
  Header: PopoverHeader,
  Title: PopoverTitle,
  Description: PopoverDescription,
});

export {
  Popover,
  PopoverAnchor,
  PopoverClose,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
};
