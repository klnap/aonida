export const menuItemLayout = "flex items-center gap-2 rounded-md text-sm outline-hidden select-none [&_svg]:pointer-events-none"

export const menuItemColors = {
  default: "text-ui-fg-base [&_svg]:text-ui-fg-subtle",
  destructive: "text-ui-tag-red-text [&_svg]:text-current",
}

export const menuItemVariants = {
  default: [menuItemColors.default, "not-data-disabled:data-highlighted:bg-ui-bg-base-hover data-disabled:text-ui-fg-disabled data-disabled:[&_svg]:text-current"],
  destructive: [menuItemColors.destructive, "not-data-disabled:hover:bg-ui-tag-red-bg not-data-disabled:data-highlighted:bg-ui-tag-red-bg data-disabled:text-ui-fg-disabled"],
}
