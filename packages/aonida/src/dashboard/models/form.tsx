import { useContext, useRef, type ReactNode } from 'react'
import { FormProvider, useForm as useStore, type DefaultValues, type FieldValues, type Path, type UseFormReturn } from 'react-hook-form'
import { DashboardRequestError, type DashboardModel } from 'aonida/contracts/dashboard'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { bindMutation } from '../api/facades.js'
import { useDashboardClient } from '../api/dashboard-queries.js'
import { FieldRenderer } from './components/model-form.js'
import { useEditor } from './editor-api.js'
import type { EditorSnapshot } from './editor-api.js'
import { CreateView } from './views/create-view.js'
import { ModelForm } from './views/document-view.js'
import { EditorState } from './view-state.js'
import { Composer, Composition, Layout, Main, Aside, Header, Footer, Section, Row, Group, Collapsible,
  Field, Fields, ArrayField, Errors, Submit, Reset, type ComposerConfig } from './composer.js'

type Mutation<T, O> = Omit<ReturnType<typeof bindMutation<T, O>>, 'use'>

type Body<T extends FieldValues> = {
  composer?: ComposerConfig
  children?: ReactNode | ((props: { Field: (props: { name: Path<T> }) => ReactNode; renderDefault(): ReactNode }) => ReactNode)
}

type OperationProps<T extends FieldValues, O> = Body<T> & {
  operation: Mutation<T, O>
  defaultValues?: DefaultValues<T>
}

type ModelProps<T extends FieldValues> = Body<T> & ({ model: string; id?: string } | { model?: never; id?: never })

/** Render from the active document editor controller inside an editor extension or field view. */
export function Editor({ children }: { readonly children: ReactNode | ((editor: EditorSnapshot) => ReactNode) }) {
  const editor = useEditor()
  return <>{typeof children === 'function' ? children(editor) : children}</>
}

function Body<T extends FieldValues>({ composer, children }: Body<T>) {
  const content = typeof children === 'function' ? children({ Field, renderDefault: () => <Fields /> }) : children
  return <div className="grid min-w-0 gap-4 has-[>aside]:lg:grid-cols-[minmax(0,1fr)_18rem]">
    {content ?? (composer ? <Layout config={composer} /> : <Fields />)}
  </div>
}

export function operationSchema<T, O>(operation: Mutation<T, O>): DashboardModel {
  return {
    id: operation.name, label: operation.name, localization: 'none', singleton: false, publishing: false,
    fields: operation.fields.map(field => ({
      ...field, dataType: field.type, localized: false, path: field.name,
      ...(field.choices && { options: field.choices.map(value => ({ value, label: value })) }),
      type: field.choices ? 'select' : field.type === 'boolean' ? 'checkbox' : field.type === 'string' ? 'text' : field.type,
    })),
  }
}

function OperationForm<T extends FieldValues, O>(props: OperationProps<T, O>) {
  const { operation } = props
  const client = useDashboardClient()
  const mutation = useMutation(operation.mutationOptions(client, useQueryClient()))
  const model = operationSchema(operation)
  const store = useStore<T>(props.defaultValues ? { defaultValues: props.defaultValues } : {})
  const submitting = useRef(false)
  const submit = store.handleSubmit(async values => {
    if (submitting.current) return
    submitting.current = true
    try {
      await mutation.mutateAsync(values)
      store.reset(values)
    } catch (error) {
      if (error instanceof DashboardRequestError) {
        for (const issue of error.issues) {
          if (model.fields.some(f => f.name === issue.field)) store.setError(issue.field as Path<T>, { type: issue.code, message: issue.message })
        }
      }
      store.setError('root.server', { type: 'server', message: error instanceof Error ? error.message : 'Operation failed' })
    } finally {
      submitting.current = false
    }
  })
  const locked = mutation.isPending || store.formState.isSubmitting
  const renderField = (field: DashboardModel['fields'][number]) =>
    <FieldRenderer key={field.path} field={field} modelId={model.id} disabled={locked} client={client} />
  return <FormProvider {...store}>
    <EditorState.Provider value={{ model, dirty: store.formState.isDirty, readOnly: false, locked, submit }}>
      <form onSubmit={submit}>
        <Composition.Provider value={<Body {...props} />}>
          <Composer fields={model.fields} renderField={renderField}>{model.fields.map(renderField)}</Composer>
        </Composition.Provider>
        <Errors />
      </form>
    </EditorState.Provider>
  </FormProvider>
}

function Root<T extends FieldValues = FieldValues, O = unknown>(props: ModelProps<T> | OperationProps<T, O> | (UseFormReturn<T> & { children: ReactNode })) {
  const editor = useContext(EditorState)
  if ('control' in props) return <FormProvider {...props} />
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
  Main, Aside, Header, Footer, Section, Row, Group, Collapsible, Field, Fields, Array: ArrayField, Submit, Reset, Errors,
})
