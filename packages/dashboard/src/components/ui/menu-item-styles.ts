export const menuItemLayout = "flex items-center gap-2 rounded-md text-sm outline-hidden select-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg.tabler-icon]:size-4 [&_svg.tabler-icon]:[stroke-width:1.5]"

export const menuItemColors = {
  default: "text-foreground [&_svg]:text-muted-foreground",
  destructive: "text-danger [&_svg]:text-current",
}

export const menuItemVariants = {
  default: [menuItemColors.default, "not-data-disabled:data-highlighted:bg-accent data-disabled:opacity-50"],
  destructive: [menuItemColors.destructive, "not-data-disabled:hover:bg-danger-surface not-data-disabled:data-highlighted:bg-danger-surface data-disabled:text-disabled-foreground"],
}
