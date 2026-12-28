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

export type DashboardPlanOperation = 'zone' | 'configure' | 'wrap' | 'replace' | 'move' | 'remove'
export type DashboardPlanTargetKind = 'element' | 'zone'
export type DashboardPlanTargetContext = 'model' | 'documentId' | 'locale' | 'stage' | 'view' | 'field' | 'schemaField' | 'canWrite'

export interface DashboardPlanTargetDescriptor {
  readonly id: BuiltinTarget
  readonly kind: DashboardPlanTargetKind
  readonly owner: 'aonida'
  readonly operations: readonly DashboardPlanOperation[]
  /** Context keys supplied by this target or inherited from its active view. */
  readonly context: readonly DashboardPlanTargetContext[]
  /** Built-in action renderers that a move may carry without a custom component. */
  readonly movableRenderer?: true
}

const elements = new Set<BuiltinTarget>([
  'shell.root', 'shell.sidebar', 'shell.header', 'shell.main', 'page.root', 'page.header',
  'page.heading', 'page.title', 'page.description', 'page.body', 'section.root', 'section.header',
  'section.title', 'section.description', 'field.root', 'field.label', 'field.description',
  'field.control', 'field.error', 'editor.status', 'editor.save', 'editor.publish', 'editor.preview',
])

export function targetKind(target: string) {
  return elements.has(target as BuiltinTarget) ? 'element' : 'zone'
}

const shellContext = ['view'] as const satisfies readonly DashboardPlanTargetContext[]
const pageContext = ['model', 'documentId', 'locale', 'stage', 'view', 'canWrite'] as const satisfies readonly DashboardPlanTargetContext[]
const fieldContext = ['model', 'locale', 'view', 'field', 'schemaField', 'canWrite'] as const satisfies readonly DashboardPlanTargetContext[]
const editorContext = ['model', 'documentId', 'locale', 'stage', 'view', 'canWrite'] as const satisfies readonly DashboardPlanTargetContext[]

/** Stable built-in target contract for extension tooling and coverage checks. */
export const dashboardPlanTargetInventory: readonly DashboardPlanTargetDescriptor[] = dashboardPlanTargets.map(id => {
  const kind = targetKind(id)
  const context = id.startsWith('field.') ? fieldContext
    : id.startsWith('editor.') ? editorContext
      : id.startsWith('page.') || id.startsWith('section.') ? pageContext
        : shellContext
  const operations: DashboardPlanOperation[] = [
    ...(kind === 'zone' ? ['zone' as const] : []),
    'configure', 'wrap', 'replace', 'remove', 'move',
  ]
  return Object.freeze({
    id,
    kind,
    owner: 'aonida',
    operations: Object.freeze(operations),
    context,
    ...(['editor.save', 'editor.publish'].includes(id) ? { movableRenderer: true as const } : {}),
  })
})

const inventoryById = new Map(dashboardPlanTargetInventory.map(target => [target.id, target]))
const builtinNamespaces = new Set(['shell', 'sidebar', 'page', 'section', 'field', 'editor'])

export function dashboardPlanTarget(target: string): DashboardPlanTargetDescriptor | undefined {
  return inventoryById.get(target as BuiltinTarget)
}

/** Built-in namespace typos are errors. App, module and package-owned slot names stay extensible. */
export function isUnknownBuiltinTarget(target: string): boolean {
  const namespace = target.split('.', 1)[0]
  return namespace !== undefined && builtinNamespaces.has(namespace) && !inventoryById.has(target as BuiltinTarget)
}
