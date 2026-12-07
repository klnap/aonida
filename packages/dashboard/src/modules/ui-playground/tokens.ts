const colors = [
  'background','foreground','card','card-foreground','primary','primary-foreground','secondary',
  'secondary-foreground','muted','muted-foreground','accent','accent-foreground','input','border',
  'ring','link','success','warning','destructive','information',
] as const

export const dashboardTokens = [
  ...colors.map(color => ({ token: `--color-${color}`, source: `--${color}` })),
  { token: '--shadow-xs', source: '--shadow-xs' },
  { token: '--shadow-md', source: '--shadow-md' },
  { token: '--shadow-lg', source: '--shadow-lg' },
]
