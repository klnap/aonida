import { Dashboard, DashboardExtension, Editor, useEditor } from 'aonida/dashboard'
import { Button, Card, CardContent, CardHeader, CardTitle } from 'aonida/ui'
import type { DashboardInjectionContext, DashboardPlanEntry } from 'aonida/dashboard'
import type { ReactNode } from 'react'

function ArticleEditorLayout({ children }: { readonly children?: ReactNode }) {
  return <Editor>{editor => <section className="grid gap-4" aria-label="Article editor layout">
    <p className="text-xs text-ui-fg-subtle">Article editor · {editor.status}</p>
    {children}
  </section>}</Editor>
}

function SeoAside() {
  return <Card>
    <CardHeader><CardTitle>SEO preview</CardTitle></CardHeader>
    <CardContent><p className="text-sm text-ui-fg-subtle">Edit the meta title in the article details to update search previews.</p></CardContent>
  </Card>
}

function SlugControl({ context, children }: { readonly context: DashboardInjectionContext; readonly children?: ReactNode }) {
  return <div className="grid gap-1">
    {children}
    {context.field === 'slug' ? <p className="text-xs text-ui-fg-subtle">Use a stable URL slug for article links.</p> : null}
  </div>
}

function ArticlePageAction() {
  const editor = useEditor()
  return <Button type="button" variant="secondary" onClick={() => navigator.clipboard.writeText(String(editor.form.store.getValues('title') ?? ''))}>
    Copy title
  </Button>
}

function ExampleModuleAction() {
  const model = useEditor(editor => editor.model.id)
  return <span className="text-xs text-ui-fg-subtle">Example module · {model}</span>
}

export const dashboardExampleDeclarations = Dashboard({ extensions: [
  { name: 'custom-article-editor', wrap: 'editor.fields', models: ['articles'], views: ['document'], component: ArticleEditorLayout },
  { name: 'article-seo-aside', zone: 'page.aside', models: ['articles'], views: ['document'], component: SeoAside },
  { name: 'article-slug-control', wrap: 'field.control', models: ['articles'], views: ['document'], fields: ['slug'], component: SlugControl },
  { name: 'article-page-action', zone: 'page.actions', models: ['articles'], views: ['document'], component: ArticlePageAction },
  { name: 'move-publish-to-toolbar', move: 'editor.publish', to: 'page.toolbar', models: ['articles'], views: ['document'] },
] }).extensions

const modulePlan: readonly DashboardPlanEntry[] = [
  { id: 'editor-action', operation: 'zone', target: 'page.actions', models: ['articles'], views: ['document'], component: ExampleModuleAction },
]

export const exampleDashboardModule = DashboardExtension({ id: 'example-dashboard', module: 'example', plan: modulePlan })
