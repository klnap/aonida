const colors = [
  'background','foreground','card','card-foreground','popover','popover-foreground','primary','primary-foreground','secondary',
  'secondary-foreground','muted','muted-foreground','accent','accent-foreground','input','border',
  'ring','success','warning','destructive','information',
  'chart-1','chart-2','chart-3','chart-4','chart-5','sidebar','sidebar-foreground','sidebar-primary',
  'sidebar-primary-foreground','sidebar-accent','sidebar-accent-foreground','sidebar-border','sidebar-ring',
] as const

export const dashboardTokens = [
  ...colors.map(color => ({ token: `--color-${color}`, source: `--${color}` })),
  { token: '--shadow-xs', source: '--shadow-xs' },
  { token: '--shadow-md', source: '--shadow-md' },
  { token: '--shadow-lg', source: '--shadow-lg' },
]
