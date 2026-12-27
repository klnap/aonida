import { useEditorForm, EditorFormProvider, type EditorValues } from './editor-form.js'
import { useSelector, type DeepKeys as Path } from '@tanstack/react-form'
import { useRef, type ReactNode } from 'react'
import { DashboardRequestError, type DashboardModel } from 'aonida/contracts/dashboard'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { bindMutation } from '../api/facades.js'
import { useDashboardClient } from '../api/dashboard-queries.js'
import { FieldRenderer } from './components/model-form.js'
import { CreateView } from './views/create-view.js'
import { ModelForm } from './views/document-view.js'
import { useEditorView } from './editor-form.js'
import { Composer, Composition, Layout, Header, Footer, Section, Row, Group, Collapsible,
  Field, Fields, ArrayField, Errors, Submit, Reset, type ComposerConfig } from './composer.js'

type Mutation<T, O> = Omit<ReturnType<typeof bindMutation<T, O>>, 'use'>

type Body<T extends EditorValues> = {
  composer?: ComposerConfig
  children?: ReactNode | ((props: { Field: (props: { name: Path<T> }) => ReactNode; renderDefault(): ReactNode }) => ReactNode)
}

type OperationProps<T extends EditorValues, O> = Body<T> & {
  operation: Mutation<T, O>
  defaultValues?: Partial<T>
}

type ModelProps<T extends EditorValues> = Body<T> & ({ model: string; id?: string } | { model?: never; id?: never })

function Body<T extends EditorValues>({ composer, children }: Body<T>) {
  const content = typeof children === 'function' ? children({ Field, renderDefault: () => <Fields /> }) : children
  return content ?? (composer ? <Layout config={composer} /> : <Fields />)
}

export function operationSchema<T, O>(operation: Mutation<T, O>): DashboardModel {
  return {
    id: operation.name, label: operation.name, localization: 'none', singleton: false, publishing: false,
    fields: operation.fields.map(field => ({
      ...field, dataType: field.type, localized: false, path: field.name,
      type: field.type === 'boolean' ? 'checkbox' : field.type === 'string' ? 'text' : field.type,
    })),
  }
}

function OperationForm<T extends EditorValues, O>(props: OperationProps<T, O>) {
  const { operation } = props
  const client = useDashboardClient()
  const mutation = useMutation(operation.mutationOptions(client, useQueryClient()))
  const model = operationSchema(operation)
  const store = useEditorForm(props.defaultValues ? { defaultValues: props.defaultValues } : {})
  const submitting = useRef(false)
  const submit = store.submit(async values => {
    if (submitting.current) return
    submitting.current = true
    try {
      await mutation.mutateAsync(values as T)
      store.reset(values)
    } catch (error) {
      if (error instanceof DashboardRequestError) {
        for (const issue of error.issues) {
          if (model.fields.some(f => f.name === issue.field)) store.report(issue.field as Path<T>, { type: issue.code, message: issue.message })
        }
      }
      store.report('root.server', { type: 'server', message: error instanceof Error ? error.message : 'Operation failed' })
    } finally {
      submitting.current = false
    }
  })
  const submittingForm = useSelector(store.control.store, state => state.isSubmitting)
  const dirty = useSelector(store.control.store, state => !state.isDefaultValue)
  const locked = mutation.isPending || submittingForm
  const renderField = (field: DashboardModel['fields'][number]) =>
    <FieldRenderer key={field.path} field={field} modelId={model.id} disabled={locked} client={client} />
  return <EditorFormProvider form={store} view={{ model, dirty, readOnly: false, locked, submit }}>
      <form onSubmit={submit}>
        <Composition.Provider value={<Body {...props} />}>
          <Composer fields={model.fields} renderField={renderField}>{model.fields.map(renderField)}</Composer>
        </Composition.Provider>
        <Errors />
      </form>
  </EditorFormProvider>
}

function Root<T extends EditorValues = EditorValues, O = unknown>(props: ModelProps<T> | OperationProps<T, O>) {
  const editor = useEditorView()
  if ('operation' in props) return <OperationForm key={props.operation.name} {...props} />
  if (props.model === undefined) {
    if (!editor) throw new Error('Form requires a model, mutation or parent editor')
    return <Body {...props} />
  }
  return <Composition.Provider value={<Body {...props} />}>
    {props.id === undefined ? <CreateView model={props.model} inline /> : <ModelForm model={props.model} id={props.id} />}
  </Composition.Provider>
}

export const Form = Object.assign(Root, {
  Header, Footer, Section, Row, Group, Collapsible, Field, Fields, Array: ArrayField, Submit, Reset, Errors,
})
