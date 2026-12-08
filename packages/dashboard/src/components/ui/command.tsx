"use client"

// Adapted from the shadcn Base UI Rhea registry. MIT, see SHADCN-LICENSE.txt.

import * as React from "react"
import { Command as CommandPrimitive } from "cmdk"
import { icons } from '../icons.js'
import { cn } from "cn"
import { menuItemLayout, menuItemColors } from "./menu-item-styles.js"
import { InputGroupInput } from './input-group.js'
import { SearchField } from './search-input.js'

function Command({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive>) {
  return (
    <CommandPrimitive
      data-slot="command"
      className={cn(
        "flex size-full flex-col overflow-hidden rounded-lg bg-popover text-popover-foreground",
        className
      )}
      {...props}
    />
  )
}

function CommandInput({ className, ...props }: Omit<React.ComponentProps<typeof CommandPrimitive.Input>, 'asChild' | 'children' | 'placeholder'>) {
  return <SearchField className={className}>
    {placeholder => <CommandPrimitive.Input {...props} asChild placeholder={placeholder}>
      <InputGroupInput {...(props['aria-label'] ? { 'aria-labelledby': props['aria-labelledby'] } : {})} />
    </CommandPrimitive.Input>}
  </SearchField>
}

function CommandList({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.List>) {
  return (
    <CommandPrimitive.List
      data-slot="command-list"
      className={cn(
        "min-h-0 scroll-py-1 overflow-x-hidden overflow-y-auto outline-none",
        className
      )}
      {...props}
    />
  )
}

function CommandEmpty({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Empty>) {
  return (
    <CommandPrimitive.Empty
      data-slot="command-empty"
      className={cn("py-6 text-center text-sm", className)}
      {...props}
    />
  )
}

function CommandGroup({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Group>) {
  return (
    <CommandPrimitive.Group
      data-slot="command-group"
      className={cn(
        "overflow-hidden p-1 text-foreground **:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:py-1.5 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground",
        className
      )}
      {...props}
    />
  )
}

function CommandSeparator({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Separator>) {
  return (
    <CommandPrimitive.Separator
      data-slot="command-separator"
      className={cn("my-1 h-px bg-border/50", className)}
      {...props}
    />
  )
}

function CommandItem({
  className,
  children,
  variant = "default",
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Item> & { variant?: keyof typeof menuItemColors }) {
  return (
    <CommandPrimitive.Item
      data-slot="command-item"
      className={cn(
        "group/command-item relative min-h-7 px-2 py-1.5 data-[disabled=true]:opacity-50",
        menuItemLayout,
        menuItemColors[variant],
        variant === "destructive" ? "data-selected:bg-danger-surface" : "data-selected:bg-muted",
        className
      )}
      {...props}
    >
      {children}
      <icons.control.selected aria-hidden="true" className="ms-auto hidden group-data-[checked=true]/command-item:block" />
    </CommandPrimitive.Item>
  )
}

function CommandShortcut({
  className,
  ...props
}: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="command-shortcut"
      className={cn(
        "ml-auto text-xs tracking-widest text-muted-foreground group-data-selected/command-item:text-foreground",
        className
      )}
      {...props}
    />
  )
}

export {
  Command,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandShortcut,
  CommandSeparator,
}
