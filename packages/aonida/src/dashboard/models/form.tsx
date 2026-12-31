import { useContext, useRef, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { FormProvider, useForm as useStore, useFormState, useWatch, type DefaultValues, type FieldValues, type Path, type UseFormReturn } from 'react-hook-form'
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
  /** Values supplied by the calling surface, excluded from editable controls and merged at submit. */
  bindings?: { readonly [K in keyof T]?: T[K] | undefined }
}

type ModelProps<T extends FieldValues> = Body<T> & ({ model: string; id?: string } | { model?: never; id?: never })

/** Render from the active document editor controller inside an editor extension or field view. */
export function Editor({ children }: { readonly children: ReactNode | ((editor: EditorSnapshot) => ReactNode) }) {
  const editor = useEditor()
  return <>{typeof children === 'function' ? children(editor) : children}</>
}

function Body<T extends FieldValues>({ composer, children, alerts }: Body<T> & { alerts?: ReactNode }) {
  const renderDefault = () => <>{alerts}<Fields /></>
  const content = typeof children === 'function' ? children({ Field, renderDefault }) : children
  return <div className="grid min-w-0 gap-4 has-[>aside]:lg:grid-cols-[minmax(0,1fr)_18rem]">
    {content ?? (composer ? <>{alerts}<Layout config={composer} /></> : renderDefault())}
  </div>
}

export function operationSchema<T, O>(operation: Mutation<T, O>): DashboardModel {
  const project = (fields: typeof operation.fields): DashboardModel['fields'] =>
    fields.map(({ fields: children, choices, format, ...field }) => ({
      ...field, dataType: field.type, localized: false, path: field.name,
      ...(children && { fields: project(children) }),
      ...(choices && { options: choices.map(value => ({ value, label: value })) }),
      type: children ? 'group' : choices ? 'select' : format === 'date' ? 'date'
        : field.type === 'boolean' ? 'checkbox' : field.type === 'string' ? 'text' : field.type,
    }))
  return {
    id: operation.name, label: operation.name, localization: 'none', singleton: false, publishing: false,
    fields: project(operation.fields),
  }
}

export function resolveOperationBindings<T extends FieldValues>(
  model: DashboardModel,
  values: { readonly [K in keyof T]?: T[K] | undefined } | undefined,
  unsupportedRequired: NonNullable<Mutation<T, unknown>['unsupportedRequired']> | undefined,
) {
  const bindings = Object.fromEntries(Object.entries(values ?? {}).filter(([, value]) => value !== undefined)) as Partial<T>
  return {
    bindings,
    fields: model.fields.filter(field => !Object.hasOwn(bindings, field.name)),
    unsupportedRequired: unsupportedRequired?.filter(input =>
      ownValue(bindings, input.segments ?? input.path.split('.')) === undefined),
  }
}

export function mergeOperationInput<T extends FieldValues>(values: T, bindings: Partial<T>): T {
  return { ...values, ...bindings } as T
}

export function hasOperationField(fields: DashboardModel['fields'], path: string): boolean {
  const [name, ...rest] = path.split('.')
  const field = fields.find(candidate => candidate.name === name)
  return Boolean(field && (!rest.length || field.fields && hasOperationField(field.fields, rest.join('.'))))
}

export function applyOperationValidationIssues(
  fields: DashboardModel['fields'],
  error: DashboardRequestError,
  setError: (path: string, issue: { type: string; message: string }) => void,
) {
  for (const issue of error.issues) {
    if (typeof issue.field === 'string' && hasOperationField(fields, issue.field))
      setError(issue.field, { type: issue.code, message: issue.message })
  }
  for (const issue of error.validationIssues) {
    if (typeof issue.path === 'string' && hasOperationField(fields, issue.path))
      setError(issue.path, { type: issue.code, message: issue.message })
  }
}

function emptyGroupValue(value: unknown): boolean {
  return value == null || value === '' ||
    (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype &&
      Object.values(value).every(emptyGroupValue))
}

// Registered controls create empty values even when the optional object was absent.
function omitEmptyGroups(fields: DashboardModel['fields'], values: FieldValues, defaults?: FieldValues) {
  for (const field of fields) {
    const group = values[field.name]
    if (!field.fields || !group || typeof group !== 'object') continue
    omitEmptyGroups(field.fields, group, defaults?.[field.name])
    if (!field.required && defaults?.[field.name] === undefined && emptyGroupValue(group)) {
      delete values[field.name]
    }
  }
}

function ownValue(value: unknown, segments: readonly string[]): unknown {
  for (const key of segments) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined
    value = (value as Record<string, unknown>)[key]
  }
  return value
}

function UnsupportedInput({ path, segments, optionalParents }: { path: string; segments?: readonly string[]; optionalParents: readonly string[] }) {
  const { t } = useTranslation('dashboard')
  const values = useWatch()
  const { defaultValues } = useFormState()
  if (ownValue(values, segments ?? path.split('.')) !== undefined || optionalParents.some(parent => {
    const keys = parent.split('.')
    return emptyGroupValue(ownValue(values, keys)) && ownValue(defaultValues, keys) === undefined
  })) return null
  return <p role="alert" className="col-span-full">{path}: {t('validation.unsupportedValue')}</p>
}

function OperationForm<T extends FieldValues, O>(props: OperationProps<T, O>) {
  const { operation } = props
  const client = useDashboardClient()
  const mutation = useMutation(operation.mutationOptions(client, useQueryClient()))
  const model = operationSchema(operation)
  const resolved = resolveOperationBindings(model, props.bindings, operation.unsupportedRequired)
  const { bindings, unsupportedRequired } = resolved
  const editableModel = { ...model, fields: resolved.fields }
  const store = useStore<T>(props.defaultValues ? { defaultValues: props.defaultValues } : {})
  const submitting = useRef(false)
  const submit = store.handleSubmit(async values => {
    if (submitting.current) return
    submitting.current = true
    try {
      omitEmptyGroups(editableModel.fields, values, store.formState.defaultValues)
      const input = mergeOperationInput(values, bindings)
      await mutation.mutateAsync(input)
      store.reset(values)
    } catch (error) {
      if (error instanceof DashboardRequestError) {
        applyOperationValidationIssues(model.fields, error,
          (path, issue) => store.setError(path as Path<T>, issue))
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
        <Composition.Provider value={<Body {...props} alerts={unsupportedRequired?.map(input =>
          <UnsupportedInput key={input.path} {...input} />)} />}>
          <Composer fields={editableModel.fields} renderField={renderField}>{editableModel.fields.map(renderField)}</Composer>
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
