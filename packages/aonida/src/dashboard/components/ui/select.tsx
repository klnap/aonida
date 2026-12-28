import { Icon } from './icon.js'
import * as React from "react";
import { Select as SelectPrimitive } from "@base-ui/react/select";
import { icons } from '../icons.js'
import { cn } from "tailwind-variants/merge";
import { SelectionDot } from "./selection-dot.js";
import { useDashboardPortalContainer } from '../../layouts/branding.js'

const SelectSizeContext = React.createContext<"small" | "medium">("medium");

type SelectRootProps = Omit<
  React.ComponentProps<typeof SelectPrimitive.Root>,
  "value" | "defaultValue" | "onValueChange"
> & {
  value?: string | null | undefined;
  defaultValue?: string | undefined;
  size?: "small" | "medium" | undefined;
  onValueChange?: ((value: string) => void) | undefined;
};

function SelectRoot({
  size = "medium",
  onValueChange,
  ...props
}: SelectRootProps) {
  return (
    <SelectSizeContext.Provider value={size}>
      <SelectPrimitive.Root
        data-slot="select"
        {...props}
        onValueChange={(value) => {
          if (typeof value === "string") onValueChange?.(value);
        }}
      />
    </SelectSizeContext.Provider>
  );
}

function SelectGroup({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Group>) {
  return (
    <SelectPrimitive.Group
      data-slot="select-group"
      className={cn("scroll-my-1.5 p-1", className)}
      {...props}
    />
  );
}

function SelectValue({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Value>) {
  return (
    <SelectPrimitive.Value
      data-slot="select-value"
      className={cn("flex flex-1 text-left", className)}
      {...props}
    />
  );
}

function SelectTrigger({
  className,
  children,
  size: triggerSize,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Trigger> & {
  size?: "sm" | "default";
}) {
  const contextSize = React.useContext(SelectSizeContext);
  const size = triggerSize ?? (contextSize === "small" ? "sm" : "default");
  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      data-size={size}
      className={cn(
        'flex w-fit items-center justify-between gap-1.5 rounded-md border-0 px-2 py-1.5 font-sans text-[13px] leading-5 font-normal whitespace-nowrap text-ui-fg-base outline-hidden data-popup-open:not-aria-invalid:not-data-invalid:shadow-borders-interactive-with-active data-disabled:cursor-not-allowed data-disabled:text-ui-fg-disabled data-placeholder:text-ui-fg-muted data-disabled:data-placeholder:text-ui-fg-disabled data-[size=default]:h-8 data-[size=sm]:h-7 data-[size=sm]:py-1 *:data-[slot=select-value]:line-clamp-1 *:data-[slot=select-value]:flex *:data-[slot=select-value]:items-center *:data-[slot=select-value]:gap-1.5 [&_svg]:pointer-events-none [&_svg:not(.dashboard-icon)]:shrink-0 [&_svg:not(.dashboard-icon,[class*="size-"])]:size-4',
        className,
      )}
      {...props}
    >
      {children}
      <SelectPrimitive.Icon
        render={
          <Icon icon={icons.control.selector} className="pointer-events-none text-ui-fg-subtle in-data-disabled:text-current" />
        }
      />
    </SelectPrimitive.Trigger>
  );
}

type SelectContentProps = React.ComponentProps<typeof SelectPrimitive.Popup> &
  Pick<
    React.ComponentProps<typeof SelectPrimitive.Positioner>,
    "align" | "alignOffset" | "side" | "sideOffset"
  >;

function SelectContent({
  className,
  children,
  side = "bottom",
  sideOffset = 8,
  align = "start",
  alignOffset = 0,
  ...props
}: SelectContentProps) {
  const container = useDashboardPortalContainer()
  return (
    <SelectPrimitive.Portal container={container ?? undefined}>
      <SelectPrimitive.Positioner
        side={side}
        sideOffset={sideOffset}
        align={align}
        alignOffset={alignOffset}
        alignItemWithTrigger={false}
        className="isolate z-[65]"
      >
        <SelectPrimitive.Popup
          data-slot="select-content"
          className={cn(
            "relative isolate z-[65] flex max-h-(--available-height) w-(--anchor-width) min-w-[min(9rem,var(--available-width))] max-w-(--available-width) origin-(--transform-origin) flex-col overflow-hidden rounded-md bg-ui-bg-base p-1 text-ui-fg-base shadow-elevation-flyout ring-1 ring-ui-border-base duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=inline-end]:slide-in-from-left-2 data-[side=inline-start]:slide-in-from-right-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
            className,
          )}
          {...props}
        >
          <SelectScrollUpButton />
          <SelectPrimitive.List className="min-h-0 overflow-x-hidden overflow-y-auto">{children}</SelectPrimitive.List>
          <SelectScrollDownButton />
        </SelectPrimitive.Popup>
      </SelectPrimitive.Positioner>
    </SelectPrimitive.Portal>
  );
}

function SelectLabel({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.GroupLabel>) {
  return (
    <SelectPrimitive.GroupLabel
      data-slot="select-label"
      className={cn("px-2 py-1 text-xs text-ui-fg-subtle", className)}
      {...props}
    />
  );
}

function SelectItem({
  className,
  children,
  label,
  textValue,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Item> & {
  textValue?: string | undefined;
}) {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      className={cn(
        'relative flex min-h-7 w-full items-center gap-2 rounded-md py-1.5 pe-8 ps-2 text-sm outline-hidden select-none focus:bg-ui-bg-base-hover focus:text-ui-fg-base not-data-[variant=destructive]:focus:**:text-ui-fg-base data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not(.dashboard-icon)]:shrink-0 [&_svg:not(.dashboard-icon,[class*="size-"])]:size-4 *:[span]:last:flex *:[span]:last:items-center *:[span]:last:gap-2',
        className,
      )}
      label={label ?? textValue}
      {...props}
    >
      <SelectPrimitive.ItemText className="flex flex-1 shrink-0 gap-2 whitespace-nowrap">
        {children}
      </SelectPrimitive.ItemText>
      <SelectPrimitive.ItemIndicator
        data-slot="select-item-indicator"
        render={
          <span className="pointer-events-none absolute end-2 flex size-4 items-center justify-center" />
        }
      >
        <SelectionDot />
      </SelectPrimitive.ItemIndicator>
    </SelectPrimitive.Item>
  );
}

function SelectSeparator({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Separator>) {
  return (
    <SelectPrimitive.Separator
      data-slot="select-separator"
      className={cn("pointer-events-none -mx-1 my-1 h-px bg-ui-border-base", className)}
      {...props}
    />
  );
}

function SelectScrollUpButton({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.ScrollUpArrow>) {
  return (
    <SelectPrimitive.ScrollUpArrow
      data-slot="select-scroll-up-button"
      className={cn(
        'top-0 z-10 flex w-full shrink-0 cursor-default items-center justify-center bg-ui-bg-base py-1 [&_svg:not([class*="size-"])]:size-4',
        className,
      )}
      {...props}
    >
      <Icon icon={icons.control.up} />
    </SelectPrimitive.ScrollUpArrow>
  );
}

function SelectScrollDownButton({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.ScrollDownArrow>) {
  return (
    <SelectPrimitive.ScrollDownArrow
      data-slot="select-scroll-down-button"
      className={cn(
        'bottom-0 z-10 flex w-full shrink-0 cursor-default items-center justify-center bg-ui-bg-base py-1 [&_svg:not([class*="size-"])]:size-4',
        className,
      )}
      {...props}
    >
      <Icon icon={icons.control.down} />
    </SelectPrimitive.ScrollDownArrow>
  );
}

const Select = Object.assign(SelectRoot, {
  Trigger: SelectTrigger,
  Content: SelectContent,
  Item: SelectItem,
  Value: SelectValue,
  Label: SelectLabel,
  Group: SelectGroup,
  Separator: SelectSeparator,
});

export {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectScrollDownButton,
  SelectScrollUpButton,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
};
