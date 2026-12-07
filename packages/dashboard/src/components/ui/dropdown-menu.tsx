import * as React from "react";
import { Menu } from "@base-ui/react/menu";
import { DirectionProvider } from "@base-ui/react/direction-provider";
import { IconCheck, IconChevronRight } from "@tabler/icons-react";
import { cn } from "cn";

const DropdownMenuPortal = Menu.Portal;
const DropdownMenuRadioGroup = Menu.RadioGroup;

function DropdownMenuRoot({
  dir,
  ...props
}: React.ComponentProps<typeof Menu.Root> & { dir?: "ltr" | "rtl" }) {
  const root = <Menu.Root data-slot="dropdown-menu" {...props} />;
  return dir ? (
    <DirectionProvider direction={dir}>{root}</DirectionProvider>
  ) : (
    root
  );
}

function DropdownMenuTrigger({
  asChild,
  children,
  ...props
}: React.ComponentProps<typeof Menu.Trigger> & { asChild?: boolean }) {
  return (
    <Menu.Trigger
      data-slot="dropdown-menu-trigger"
      render={asChild && React.isValidElement(children) ? children : undefined}
      {...props}
    >
      {asChild ? undefined : children}
    </Menu.Trigger>
  );
}

type MenuCloseType = Parameters<
  Extract<
    React.ComponentProps<typeof Menu.Popup>["finalFocus"],
    (...args: never[]) => unknown
  >
>[0];
type FocusLifecycleHandler = (event: {
  preventDefault(): void;
  defaultPrevented: boolean;
}) => void;
type PopupPosition = Pick<
  React.ComponentProps<typeof Menu.Positioner>,
  "align" | "alignOffset" | "side" | "sideOffset"
>;

function DropdownMenuContent({
  className,
  children,
  side = "bottom",
  sideOffset = 4,
  align = "start",
  alignOffset = 0,
  onCloseAutoFocus,
  finalFocus,
  positionerClassName = "isolate z-[65] outline-none",
  ...props
}: React.ComponentProps<typeof Menu.Popup> &
  PopupPosition & {
    onCloseAutoFocus?: FocusLifecycleHandler | undefined;
    positionerClassName?: string | undefined;
  }) {
  const resolveFinalFocus = React.useCallback(
    (closeType: MenuCloseType) => {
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

  return (
    <Menu.Portal>
      <Menu.Positioner
        className={positionerClassName}
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
      >
        <Menu.Popup
          data-slot="dropdown-menu-content"
          className={cn(
            "z-[65] max-h-(--available-height) w-(--anchor-width) min-w-32 origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-2xl bg-popover p-1 text-popover-foreground shadow-lg ring-1 ring-foreground/5 duration-100 outline-none data-[side=bottom]:slide-in-from-top-2 data-[side=inline-end]:slide-in-from-left-2 data-[side=inline-start]:slide-in-from-right-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 dark:ring-foreground/10 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:overflow-hidden data-closed:fade-out-0 data-closed:zoom-out-95",
            className,
          )}
          finalFocus={onCloseAutoFocus ? resolveFinalFocus : finalFocus}
          {...props}
        >
          {children}
        </Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  );
}

function DropdownMenuGroup({
  ...props
}: React.ComponentProps<typeof Menu.Group>) {
  return <Menu.Group data-slot="dropdown-menu-group" {...props} />;
}

function DropdownMenuLabel({
  className,
  inset,
  ...props
}: React.ComponentProps<typeof Menu.GroupLabel> & { inset?: boolean }) {
  return (
    <Menu.GroupLabel
      data-slot="dropdown-menu-label"
      data-inset={inset}
      className={cn(
        "px-2 py-1 text-xs text-muted-foreground data-inset:pl-7",
        className,
      )}
      {...props}
    />
  );
}

function DropdownMenuItem({
  className,
  children,
  onSelect,
  onClick,
  asChild,
  textValue,
  inset,
  variant = "default",
  ...props
}: React.ComponentProps<typeof Menu.Item> & {
  onSelect?: (event: React.MouseEvent<HTMLElement>) => void;
  asChild?: boolean;
  textValue?: string;
  inset?: boolean;
  variant?: "default" | "destructive";
}) {
  return (
    <Menu.Item
      render={asChild && React.isValidElement(children) ? children : undefined}
      label={props.label ?? textValue}
      data-slot="dropdown-menu-item"
      data-inset={inset}
      data-variant={variant}
      className={cn(
        'group/dropdown-menu-item relative flex min-h-7 cursor-default items-center gap-2 rounded-xl px-2 py-1.5 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground data-inset:pl-7 data-[variant=destructive]:text-destructive data-[variant=destructive]:focus:bg-destructive/10 data-[variant=destructive]:focus:text-destructive dark:data-[variant=destructive]:focus:bg-destructive/20 data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*="size-"])]:size-4 data-[variant=destructive]:*:[svg]:text-destructive',
        className,
      )}
      {...props}
      onClick={(event) => {
        onClick?.(event);
        onSelect?.(event);
      }}
    >
      {asChild ? undefined : children}
    </Menu.Item>
  );
}

function DropdownMenuSubMenu({
  children,
  ...props
}: React.ComponentProps<typeof Menu.SubmenuRoot>) {
  return (
    <Menu.SubmenuRoot data-slot="dropdown-menu-sub" {...props}>
      {children}
    </Menu.SubmenuRoot>
  );
}

function DropdownMenuSubMenuTrigger({
  className,
  children,
  inset,
  ...props
}: React.ComponentProps<typeof Menu.SubmenuTrigger> & { inset?: boolean }) {
  return (
    <Menu.SubmenuTrigger
      data-slot="dropdown-menu-sub-trigger"
      data-inset={inset}
      className={cn(
        'flex min-h-7 cursor-default items-center gap-2 rounded-xl px-2 py-1.5 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground data-inset:pl-7 data-popup-open:bg-accent data-popup-open:text-accent-foreground data-open:bg-accent data-open:text-accent-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*="size-"])]:size-4',
        className,
      )}
      {...props}
    >
      {children}
      <IconChevronRight aria-hidden="true" className="ml-auto" />
    </Menu.SubmenuTrigger>
  );
}

function DropdownMenuCheckboxItem({
  className,
  children,
  inset,
  ...props
}: React.ComponentProps<typeof Menu.CheckboxItem> & { inset?: boolean }) {
  return (
    <Menu.CheckboxItem
      data-slot="dropdown-menu-checkbox-item"
      data-inset={inset}
      className={cn(
        'relative flex min-h-7 cursor-default items-center gap-2 rounded-xl py-1.5 pr-8 pl-2 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground focus:**:text-accent-foreground data-inset:pl-7 data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*="size-"])]:size-4',
        className,
      )}
      {...props}
    >
      <span
        className="pointer-events-none absolute right-2 flex items-center justify-center"
        data-slot="dropdown-menu-checkbox-item-indicator"
      >
        <Menu.CheckboxItemIndicator>
          <IconCheck aria-hidden="true" />
        </Menu.CheckboxItemIndicator>
      </span>
      {children}
    </Menu.CheckboxItem>
  );
}

function DropdownMenuRadioItem({
  className,
  children,
  onSelect,
  onClick,
  inset,
  textValue,
  ...props
}: React.ComponentProps<typeof Menu.RadioItem> & {
  onSelect?: (event: React.MouseEvent<HTMLElement>) => void;
  inset?: boolean;
  textValue?: string;
}) {
  return (
    <Menu.RadioItem
      data-slot="dropdown-menu-radio-item"
      data-inset={inset}
      label={props.label ?? textValue}
      className={cn(
        'relative flex min-h-7 cursor-default items-center gap-2 rounded-xl py-1.5 pr-8 pl-2 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground focus:**:text-accent-foreground data-inset:pl-7 data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*="size-"])]:size-4',
        className,
      )}
      {...props}
      onClick={(event) => {
        onClick?.(event);
        onSelect?.(event);
      }}
    >
      <span
        className="pointer-events-none absolute right-2 flex items-center justify-center"
        data-slot="dropdown-menu-radio-item-indicator"
      >
        <Menu.RadioItemIndicator>
          <IconCheck aria-hidden="true" />
        </Menu.RadioItemIndicator>
      </span>
      {children}
    </Menu.RadioItem>
  );
}

function DropdownMenuSeparator({
  className,
  ...props
}: React.ComponentProps<typeof Menu.Separator>) {
  return (
    <Menu.Separator
      data-slot="dropdown-menu-separator"
      className={cn("-mx-1 my-1 h-px bg-border/50", className)}
      {...props}
    />
  );
}

function DropdownMenuShortcut({
  className,
  ...props
}: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="dropdown-menu-shortcut"
      className={cn(
        "ml-auto text-xs tracking-widest text-muted-foreground group-focus/dropdown-menu-item:text-accent-foreground",
        className,
      )}
      {...props}
    />
  );
}

function DropdownMenuSubMenuContent({
  className,
  children,
  sideOffset = 0,
  alignOffset = -3,
  ...props
}: React.ComponentProps<typeof Menu.Popup> & {
  sideOffset?: number | undefined;
  alignOffset?: number | undefined;
}) {
  return (
    <DropdownMenuContent
      data-slot="dropdown-menu-sub-content"
      className={cn(
        "w-auto min-w-[96px] rounded-2xl bg-popover p-1 text-popover-foreground shadow-lg ring-1 ring-foreground/5 duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 dark:ring-foreground/10 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
        className,
      )}
      align="start"
      alignOffset={alignOffset}
      side="right"
      sideOffset={sideOffset}
      positionerClassName="isolate z-[66] outline-none"
      {...props}
    >
      {children}
    </DropdownMenuContent>
  );
}

const DropdownMenuSub = DropdownMenuSubMenu;
const DropdownMenuSubTrigger = DropdownMenuSubMenuTrigger;
const DropdownMenuSubContent = DropdownMenuSubMenuContent;

const DropdownMenu = Object.assign(DropdownMenuRoot, {
  Trigger: DropdownMenuTrigger,
  Content: DropdownMenuContent,
  Item: DropdownMenuItem,
  CheckboxItem: DropdownMenuCheckboxItem,
  RadioGroup: DropdownMenuRadioGroup,
  RadioItem: DropdownMenuRadioItem,
  Separator: DropdownMenuSeparator,
  Group: DropdownMenuGroup,
  Label: DropdownMenuLabel,
  Shortcut: DropdownMenuShortcut,
  SubMenu: DropdownMenuSubMenu,
  SubMenuTrigger: DropdownMenuSubMenuTrigger,
  SubMenuContent: DropdownMenuSubMenuContent,
  Sub: DropdownMenuSub,
  SubTrigger: DropdownMenuSubTrigger,
  SubContent: DropdownMenuSubContent,
  Portal: DropdownMenuPortal,
});

export {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubMenu,
  DropdownMenuSubMenuContent,
  DropdownMenuSubMenuTrigger,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
};
