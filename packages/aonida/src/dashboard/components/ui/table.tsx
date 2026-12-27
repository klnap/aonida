import * as React from "react"
import { cn } from "tailwind-variants/merge"

type TableAppearance = "table" | "grid"
const TableAppearanceContext = React.createContext<TableAppearance>("table")

function Table({ className, appearance = "table", containerProps, ...props }: React.ComponentProps<"table"> & { appearance?: TableAppearance; containerProps?: React.ComponentProps<"div"> }) {
  const { className: containerClassName, ...containerAttributes } = containerProps ?? {}
  return (
    <div
      {...containerAttributes}
      data-slot="table-container"
      className={cn("relative isolate min-w-0 w-full max-w-full overflow-x-auto", containerClassName)}
    >
      <TableAppearanceContext.Provider value={appearance}>
        <table
          data-slot="table"
          className={cn(
            "txt-compact-small w-full caption-bottom text-ui-fg-subtle",
            appearance === "grid"
              ? "[&_:is([data-slot=badge],[data-slot=button])]:[font-size:inherit]"
              : "[&_tbody_:is([data-slot=badge],[data-slot=button])]:[font-size:inherit]",
            className
          )}
          {...props}
        />
      </TableAppearanceContext.Provider>
    </div>
  )
}

function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
  const grid = React.useContext(TableAppearanceContext) === "grid"
  return (
    <thead
      data-slot="table-header"
      className={cn("txt-compact-small-plus bg-ui-bg-subtle [&_tr]:bg-ui-bg-subtle [&_tr:hover]:bg-ui-bg-subtle", grid ? "[&_tr]:border-b" : "border-y border-ui-border-base", className)}
      {...props}
    />
  )
}

function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
  return (
    <tbody
      data-slot="table-body"
      className={cn("[&_tr:last-child]:border-0", className)}
      {...props}
    />
  )
}

function TableFooter({ className, ...props }: React.ComponentProps<"tfoot">) {
  return (
    <tfoot
      data-slot="table-footer"
      className={cn(
        "border-t bg-ui-bg-subtle [&>tr]:last:border-b-0",
        className
      )}
      {...props}
    />
  )
}

function TableRow({ className, ...props }: React.ComponentProps<"tr">) {
  const grid = React.useContext(TableAppearanceContext) === "grid"
  return (
    <tr
      data-slot="table-row"
      className={cn(
        "border-b transition-colors hover:bg-ui-bg-base-hover has-aria-expanded:bg-ui-bg-base-hover [&:is([data-state=selected],[data-context-active])]:bg-ui-bg-highlight [&:is([data-state=selected],[data-context-active]):hover]:bg-ui-bg-highlight-hover",
        !grid && "border-ui-border-base bg-ui-bg-base focus-visible:bg-ui-bg-base-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ui-border-interactive has-[:is(a,[data-table-row-link]):focus-visible]:bg-ui-bg-base-hover data-[state=selected]:focus-visible:bg-ui-bg-highlight-hover data-[state=selected]:has-[:is(a,[data-table-row-link]):focus-visible]:bg-ui-bg-highlight-hover motion-reduce:transition-none",
        className
      )}
      {...props}
    />
  )
}

const cellSpacing = "h-11 bg-inherit ps-0 pe-4 py-1 align-middle whitespace-nowrap last:pe-0"

function TableHead({ className, ...props }: React.ComponentProps<"th">) {
  const grid = React.useContext(TableAppearanceContext) === "grid"
  return (
    <th
      data-slot="table-head"
      className={cn(
        "txt-compact-small-plus",
        grid ? "h-10 px-2 text-left align-middle whitespace-nowrap [&:has([role=checkbox])]:pr-0"
          : cn(cellSpacing, "h-10 text-start"),
        className
      )}
      {...props}
    />
  )
}

function TableCell({ className, ...props }: React.ComponentProps<"td">) {
  const grid = React.useContext(TableAppearanceContext) === "grid"
  return (
    <td
      data-slot="table-cell"
      className={cn(
        grid ? "p-2 align-middle whitespace-nowrap [&:has([role=checkbox])]:pr-0" : cellSpacing,
        className
      )}
      {...props}
    />
  )
}

function TableCaption({
  className,
  ...props
}: React.ComponentProps<"caption">) {
  return (
    <caption
      data-slot="table-caption"
      className={cn("mt-4 text-ui-fg-subtle", className)}
      {...props}
    />
  )
}

export {
  Table,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableCell,
  TableCaption,
}
