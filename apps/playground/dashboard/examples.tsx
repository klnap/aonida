import { Dashboard, DashboardExtension, Editor, useEditor } from 'aonida/dashboard'
import { Button, Card, CardContent, CardHeader, CardTitle } from 'aonida/ui'
import type { DashboardInjectionContext, DashboardPlanEntry } from 'aonida/dashboard'
import { useTranslation } from 'react-i18next'
import type { ReactNode } from 'react'

function ArticleEditorLayout({ children }: { readonly children?: ReactNode }) {
  const { t } = useTranslation('dashboard')
  return <Editor>{editor => {
    const status = {
      loading: t('developer.dashboardExamples.status.loading'),
      saved: t('developer.dashboardExamples.status.saved'),
      dirty: t('developer.dashboardExamples.status.dirty'),
      saving: t('developer.dashboardExamples.status.saving'),
      failed: t('developer.dashboardExamples.status.failed'),
      conflict: t('developer.dashboardExamples.status.conflict'),
    }[editor.status]
    return <section className="grid gap-4" aria-label={t('developer.dashboardExamples.articleEditorLayout')}>
      <p className="text-xs text-ui-fg-subtle">{t('developer.dashboardExamples.editorStatus', { status })}</p>
      {children}
    </section>
  }}</Editor>
}

function SeoAside() {
  const { t } = useTranslation('dashboard')
  return <Card>
    <CardHeader><CardTitle>{t('developer.dashboardExamples.seoPreview')}</CardTitle></CardHeader>
    <CardContent><p className="text-sm text-ui-fg-subtle">{t('developer.dashboardExamples.seoGuidance')}</p></CardContent>
  </Card>
}

function SlugControl({ context, children }: { readonly context: DashboardInjectionContext; readonly children?: ReactNode }) {
  const { t } = useTranslation('dashboard')
  return <div className="grid gap-1">
    {children}
    {context.field === 'slug' ? <p className="text-xs text-ui-fg-subtle">{t('developer.dashboardExamples.slugGuidance')}</p> : null}
  </div>
}

function ArticlePageAction() {
  const editor = useEditor()
  const { t } = useTranslation('dashboard')
  return <Button type="button" variant="secondary" onClick={() => navigator.clipboard.writeText(String(editor.form.store.getValues('title') ?? ''))}>
    {t('developer.dashboardExamples.copyTitle')}
  </Button>
}

function ExampleModuleAction() {
  const model = useEditor(editor => editor.model.id)
  const { t } = useTranslation('dashboard')
  return <span className="text-xs text-ui-fg-subtle">{t('developer.dashboardExamples.moduleAction', { model })}</span>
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
