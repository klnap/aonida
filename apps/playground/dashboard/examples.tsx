import { Dashboard, DashboardExtension, Editor, Field, FormController, useEditor, useEditorTitle } from 'aonida/dashboard'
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
  const title = useEditorTitle()
  const { t } = useTranslation('dashboard')
  return <Card data-playground-seo-panel="">
    <CardHeader><CardTitle>{t('developer.dashboardExamples.seoPreview')}</CardTitle></CardHeader>
    <CardContent><strong>{title}</strong><p className="text-sm text-ui-fg-subtle">{t('developer.dashboardExamples.seoGuidance')}</p></CardContent>
  </Card>
}

function SlugControl({ context }: { readonly context: DashboardInjectionContext }) {
  const editor = useEditor()
  const definition = editor.model.fields.find(field => field.name === (context.schemaField ?? context.field))
  if (!definition) return null
  const name = context.field ?? definition.name
  return <Field name={name} disabled={context.canWrite === false}>
    <Field.Label optional={!definition.required}>{definition.label}</Field.Label>
    {definition.description ? <Field.Description>{definition.description}</Field.Description> : null}
    <FormController name={name} control={editor.form.store.control} render={({ field, fieldState }) => <>
      <Field.Control {...field} disabled={context.canWrite === false} value={field.value ?? ''} aria-invalid={fieldState.invalid} data-playground-slug-control="" />
      <Field.Error>{fieldState.error?.message}</Field.Error>
    </>} />
  </Field>
}

function ArticleTitle({ children }: { readonly children?: ReactNode }) {
  return <div className="rounded-md border border-ui-border-base px-2 py-1" data-example-title="">{children}</div>
}

function ArticlePageAction() {
  const title = useEditorTitle()
  const { t } = useTranslation('dashboard')
  return <Button type="button" variant="secondary" onClick={() => navigator.clipboard.writeText(title)}>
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
  { name: 'article-title', wrap: 'page.title', models: ['articles'], views: ['document'], component: ArticleTitle },
  { name: 'article-slug-control', replace: 'field.control', models: ['articles'], views: ['document'], fields: ['slug'], component: SlugControl },
  { name: 'article-page-action', zone: 'page.actions', models: ['articles'], views: ['document'], component: ArticlePageAction },
  { name: 'move-publish-to-toolbar', move: 'editor.publish', to: 'page.toolbar', models: ['articles'], views: ['document'] },
] }).extensions

const modulePlan: readonly DashboardPlanEntry[] = [
  { id: 'editor-action', operation: 'zone', target: 'page.actions', models: ['articles'], views: ['document'], component: ExampleModuleAction },
]

export const exampleDashboardModule = DashboardExtension({ id: 'example-dashboard', module: 'example', plan: modulePlan })
