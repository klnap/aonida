export const dashboardPlanTargets = [
  'shell.root',
  'shell.sidebar',
  'shell.header',
  'shell.header.actions',
  'shell.main',
  'sidebar.header',
  'sidebar.navigation',
  'sidebar.footer',
  'page.root',
  'page.header',
  'page.heading',
  'page.title',
  'page.description',
  'page.actions',
  'page.toolbar',
  'page.body',
  'page.content',
  'page.aside',
  'section.root',
  'section.header',
  'section.title',
  'section.description',
  'section.actions',
  'section.content',
  'field.root',
  'field.label',
  'field.description',
  'field.control',
  'field.error',
  'field.actions',
  'editor.fields',
  'editor.tabs',
  'editor.status',
  'editor.save',
  'editor.publish',
  'editor.preview',
  'editor.metadata',
  'editor.revisions',
  'editor.localization',
] as const


type BuiltinTarget = typeof dashboardPlanTargets[number]
export type DashboardPlanTarget = BuiltinTarget | (string & {})

const elements = new Set<BuiltinTarget>([
  'shell.root', 'shell.sidebar', 'shell.header', 'shell.main', 'page.root', 'page.header',
  'page.heading', 'page.title', 'page.description', 'page.body', 'section.root', 'section.header',
  'section.title', 'section.description', 'field.root', 'field.label', 'field.description',
  'field.control', 'field.error', 'editor.status', 'editor.save', 'editor.publish', 'editor.preview',
])

export function targetKind(target: string) {
  return elements.has(target as BuiltinTarget) ? 'element' : 'zone'
}
