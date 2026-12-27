import { z } from 'zod'
import type { FormState } from './view-state.js'
import { DashboardConfigurationContext, type BrowserRule } from '../hooks/dashboard-configuration.js'
import { isJsonValue, nativeSchema, computedValues, slugify, type Computation, type JsonValue } from '../../contracts/dashboard/field-rules.js'
import type { DashboardField, DashboardModel } from 'aonida/contracts/dashboard'
import { useCallback, useContext, useEffect, useMemo, useRef, type ReactNode } from 'react'
import { evaluate, getBy, setBy, revalidateLogic, useField, useSelector, type AnyFormApi } from '@tanstack/react-form'

import { formContext, useAppForm } from './form-hooks.js'

// Field names in the compiled Dashboard schema are dynamic. Keep path conversion
// at the boundary, including the bracket notation used by native array metadata.
export type EditorValues = Record<string, unknown>
export type EditorIssue = { type: string; message?: string }
type Submit = (values: EditorValues) => Promise<void>
const nativePath = (name: string) => name.replace(/\.(\d+)(?=\.|$)/g, '[$1]')
const modelPath = (name: string) => name.replace(/\[(\d+)\]/g, '.$1')

function issueTree(control: AnyFormApi, name?: string, exact = false) {
  let errors: EditorValues = {}
  const metas = control.state.fieldMeta
  const entries = name && exact ? [[nativePath(name), metas[nativePath(name)]] as const] : Object.entries(metas)
  for (const [path, meta] of entries) {
    const key = modelPath(path)
    if (name && key !== name && (exact || !key.startsWith(name + '.'))) continue
    const issue = meta?.errors[0]
    if (issue) errors = setBy(errors, path, typeof issue === 'string' ? { type: 'invalid', message: issue }
      : typeof issue.type === 'string' ? issue : { type: 'invalid', message: issue.message })
  }
  return errors
}

// Form may also contain non-document inputs (for example an upload).
// TanStack replaces edited branches, so unchanged JSON needs checking only once.
const checked = new WeakSet<object>()
function documentValue(value: unknown): value is JsonValue {
  if (!value || typeof value !== 'object') return isJsonValue(value)
  if (checked.has(value)) return true
  if (!isJsonValue(value)) return false
  checked.add(value)
  return true
}

function documentAt(values: EditorValues, name: string): Record<string, JsonValue> {
  const match = /^(translations\.l\d+|shared)\./.exec(name)
  const data: Record<string, JsonValue> = {}
  function add(input: unknown) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return
    for (const [key, value] of Object.entries(input)) {
      if (key !== '__proto__' && documentValue(value)) data[key] = value
    }
  }
  if (match) add(values.shared)
  add(match ? getBy(values, match[1]!) : values)
  return data
}

function schemaFor(rule: BrowserRule | undefined, field: Parameters<typeof nativeSchema>[0] &
  Pick<DashboardField, 'name' | 'required' | 'nullable'>, values: EditorValues, locale?: string) {
  const base = nativeSchema(field)
  const data = documentAt(values, field.name)
  const ruleSchema = rule?.validate?.(base, { data, locale, value: getBy(values, field.name) }) ?? base
  const schema = field.nullable ? ruleSchema.nullable() : ruleSchema
  return field.required ? schema : schema.optional()
}

// Build the submission shape from the snapshot, including unmounted tabs.
// A tuple preserves each row's own block type, options and validation context.
function submissionShape(fields: readonly DashboardField[], rules: Readonly<Record<string, BrowserRule>> | undefined,
  values: EditorValues, prefix: string, locale?: string, localized?: boolean): z.ZodType<Record<string, unknown>, Record<string, unknown>> {
  const shape: Record<string, z.ZodType> = {}
  for (const field of fields) {
    if (localized !== undefined && field.localized !== localized && field.type !== 'group') continue
    if (field.type === 'computed' || field.type === 'generated' || field.type === 'identifier') continue
    const name = prefix + field.name
    const value = getBy(values, name)
    const rule = rules?.[field.path]
    const source = field.optionsFrom && getBy(values, prefix + field.optionsFrom.field)
    const options = field.optionsFrom?.choices[String(source)]
    const skip = field.serverValidation && !rule?.validate || field.persistedComputed && !rule?.compute
    let schema = skip ? z.unknown() : schemaFor(rule, {
      ...field, name, ...(field.optionsFrom && { options: options ?? [] }),
    }, values, locale)
    if (field.type === 'group' && field.fields && value != null) {
      schema = schema.and(submissionShape(field.fields, rules, values, name + '.', locale, localized))
    }
    if ((field.type === 'array' || field.type === 'blocks') && Array.isArray(value)) {
      const rows = value.map((row, i) => submissionShape(field.fields ??
        field.blocks?.find(block => block.id === row?.type)?.fields ?? [], rules, values, name + '.' + i + '.', locale))
      const [first, ...rest] = rows
      if (first) schema = schema.and(z.tuple([first, ...rest]))
    }
    if (field.type !== 'group' || localized === undefined || field.localized === localized || value != null)
      shape[field.name] = schema
  }
  return z.looseObject(shape)
}

function bindRules(fields: readonly DashboardField[], rules?: Readonly<Record<string, BrowserRule>>): Computation[] {
  return fields.map(field => ({
    ...field, ...rules?.[field.path],
    ...(field.fields && { fields: bindRules(field.fields, rules) }),
    ...(field.blocks && { blocks: field.blocks.map(block => ({ id: block.id, fields: bindRules(block.fields, rules) })) }),
  }))
}

export function useEditorForm({ defaultValues = {}, onEdit, model, locale, locales, draft = false }: {
  locales?: readonly { locale: string }[] | undefined
  draft?: boolean
  model?: DashboardModel
  locale?: string | undefined
  onEdit?: (path: string, value: unknown, api: AnyFormApi) => void
  defaultValues?: EditorValues | undefined
}) {
  const rules = useContext(DashboardConfigurationContext).modelRules?.[model?.id ?? '']
  const computed = useMemo(() => bindRules(model?.fields ?? [], rules), [model, rules])
  const initial = useRef(defaultValues)
  const control = useAppForm({
    defaultValues: initial.current,
    validationLogic: revalidateLogic({ mode: 'blur', modeAfterSubmission: 'change' }),
    listeners: { onChange: ({ fieldApi, formApi }) => {
      const path = modelPath(fieldApi.name)
      onEdit?.(path, fieldApi.state.value, formApi)
      if (!rules) return
      const prefix = /^(translations\.l\d+\.|shared\.)/.exec(path)?.[1] ?? ''
      const refresh = (target: string, code?: string) => {
        const data = documentAt(formApi.state.values, target + '_')
        const changes = computedValues(computed, data, code, target === 'shared.' ? 'document' : target ? 'localized' : undefined)
        for (const [key, value] of Object.entries(changes)) {
          if (!evaluate(value, data[key])) formApi.setFieldValue(target + key, value, { dontRunListeners: true })
        }
      }
      refresh(prefix, locales?.[Number(prefix.split('.')[1]?.slice(1))]?.locale ?? locale)
      if (prefix === 'shared.') locales?.forEach((item, index) => {
        const target = 'translations.l' + index
        if (Object.keys(getBy(formApi.state.values, target) ?? {}).length) refresh(target + '.', item.locale)
      })
    } },
    onSubmitMeta: undefined as Submit | undefined,
    onSubmit: ({ value, meta }) => meta?.(value),
  })
  return useMemo(() => {
    const elements = new Map<string, HTMLElement>()
    const focus = (path: string) => elements.get(path)?.focus()
    function issues(name?: string, exact?: boolean) { return issueTree(control, name, exact) }
    const clearIssues = (paths: string | Iterable<string>) => {
      for (const path of typeof paths === 'string' ? [paths] : paths) {
        control.setFieldMeta(nativePath(path), previous => ({ ...previous, errorMap: { ...previous.errorMap, onServer: undefined } }))
      }
    }
    function read(): EditorValues
    function read(path: string): unknown
    function read(path?: string): unknown {
      return path === undefined ? control.state.values : control.getFieldValue(nativePath(path))
    }
    const editor = {
      control, model, rules, locale, locales, draft, elements, focus, issues, clearIssues,
      read,
      write: (path: string, value: unknown, options?: { initialize: true }) =>
        control.setFieldValue(nativePath(path), value, options ? { dontUpdateMeta: true, dontValidate: true } : undefined),
      inspect(path: string) {
        const key = nativePath(path)
        return { error: getBy(issues(path), key) as EditorIssue | undefined,
          isDirty: !evaluate(control.getFieldValue(key), getBy(control.options.defaultValues, key)) }
      },
      report(path: string, issue: EditorIssue, options?: { shouldFocus: true }) {
        control.setFieldMeta(nativePath(path), previous => ({ ...previous, isTouched: true, errorMap: { ...previous.errorMap, onServer: issue } }))
        if (options?.shouldFocus) focus(path)
      },
      acknowledge(values: EditorValues) {
        // Updating defaults on an untouched form replaces current values. Only
        // advance that baseline if there has been no intervening edit.
        if (!control.state.isTouched && !evaluate(control.state.values, values)) return
        initial.current = structuredClone(values)
        control.update({ ...control.options, defaultValues: initial.current })
      },
      reset(values?: EditorValues) {
        if (values) initial.current = values
        control.reset(values)
      },
      async validate(scope?: string) {
        for (const [path, meta] of Object.entries(control.state.fieldMeta)) {
          if (meta?.errorMap.onSubmit) control.setFieldMeta(path, previous => ({
            ...previous, errorMap: { ...previous.errorMap, onSubmit: undefined },
          }))
        }
        if (!locales) await control.validateAllFields('submit')
        if (!model || draft) return control.state.isValid
        const values = control.state.values
        const translations: Record<string, z.ZodType> = {}
        locales?.forEach((item, index) => {
          if (scope && item.locale !== scope) return
          const key = 'l' + index
          if (!getBy(values, 'translations.' + key)) return
          translations[key] = submissionShape(model.fields, rules, values, 'translations.' + key + '.', item.locale, true)
        })
        const schema = locales ? z.looseObject({
          shared: submissionShape(model.fields, rules, values, 'shared.', undefined, false).nullish(),
          translations: z.looseObject(translations),
        }) : submissionShape(model.fields, rules, values, '', locale)
        const result = await control.parseValuesWithSchemaAsync(schema)
        if (values !== control.state.values) return false
        for (const [path, errors] of Object.entries(result?.fields ?? {})) {
          control.setFieldMeta(path, meta => ({ ...meta, isTouched: true, errorMap: { ...meta.errorMap, onSubmit: errors } }))
        }
        return !result && (!!locales || control.state.isValid)
      },
      submit: (run: Submit) => (event?: { preventDefault(): void }) => {
        event?.preventDefault()
        return control.handleSubmit(run)
      },
      observe(run: (values: EditorValues) => void) {
        let previous = control.state.values
        const subscription = control.store.subscribe(() => {
          const values = control.state.values
          if (previous === values) return
          previous = values
          run(values)
        })
        return () => subscription.unsubscribe()
      },
    }
    Object.assign(control, { editor })
    return editor
  }, [control, model, rules, locale, locales, draft])
}

type EditorForm = ReturnType<typeof useEditorForm>

export function EditorFormProvider({ form, children, view }: { form: EditorForm; children: ReactNode; view?: FormState }) {
  Object.assign(form.control, { view })
  return <form.control.AppForm>{children}</form.control.AppForm>
}

function isEditor(instance: AnyFormApi): instance is EditorForm['control'] & { editor: EditorForm; view?: FormState } {
  return !!instance && 'editor' in instance
}

export function useEditorView() {
  const instance = useContext(formContext)
  return isEditor(instance) ? instance.view : undefined
}

export function useEditorInstance() {
  const instance = useContext(formContext)
  if (!isEditor(instance)) throw new Error('An editor form is required.')
  return instance.editor
}

export function useSelection({ control, name, disabled }: { control?: AnyFormApi; name?: string | readonly string[]; disabled?: boolean; exact?: boolean }) {
  const context = useContext(formContext)
  return useSelector((control ?? context).store, state => disabled ? undefined :
    typeof name === 'string' ? getBy(state.values, name) : name ? name.map(path => getBy(state.values, path)) : state.values,
    { compare: (a, b) => a === b || Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, i) => value === b[i]) })
}

export function useIssues({ control, name, exact }: { control?: AnyFormApi; name?: string; exact?: boolean } = {}) {
  const context = useContext(formContext)
  const api = control ?? context
  const errors = useSelector(api.store, () => issueTree(api, name, exact), { compare: evaluate })
  return { errors }
}

function fieldAt(fields: readonly DashboardField[], key: string, data: EditorValues): DashboardField | undefined {
  const segments = key.split('.')
  let field: DashboardField | undefined
  for (let index = 0; index < segments.length; index++) {
    field = fields.find(candidate => candidate.name === segments[index])
    if (!field || index === segments.length - 1) return field
    if (field.type === 'array' || field.type === 'blocks') index++
    if (field.type === 'blocks') {
      const row = getBy(data, segments.slice(0, index + 1).join('.'))
      fields = field.blocks?.find(block => block.id === row?.type)?.fields ?? []
    } else fields = field.fields ?? []
  }
  return undefined
}

type Binding = { control: AnyFormApi; name: string; validate?: ((value: unknown) => string | boolean | undefined) | undefined }
export function useFieldBinding({ control, name, validate }: Binding) {
  const { elements, clearIssues, model, rules, locale: selectedLocale, locales, draft } = useEditorInstance()
  const locale = locales?.[Number(/^translations\.l(\d+)\./.exec(name)?.[1])]?.locale ?? selectedLocale
  const key = name.replace(/^(translations\.l\d+|shared)\./, '')
  const declaration = useSelector(control.store, state =>
    model && fieldAt(model.fields, key, documentAt(state.values, name)))
  const rule = rules?.[declaration?.path ?? key]
  const blurred = useSelector(control.store, state => state.fieldMeta[nativePath(name)]?.isBlurred)
  // Cache only schema dependencies. Values and interaction metadata live in Form.
  const selectSchema = useMemo(() => {
    let cached: ReturnType<typeof schemaFor> | undefined
    const reads = new Map<string, unknown>()
    let enumerated = false
    let lastInput: EditorValues | undefined
    return (state: { values: EditorValues }) => {
      if (!declaration || validate || declaration.persistedComputed) return undefined
      if (declaration.optionsFrom) {
        const { field, choices } = declaration.optionsFrom
        const source = getBy(state.values, name.slice(0, name.lastIndexOf('.') + 1) + field)
        if (cached && (lastInput === state.values || !rule?.validate && Object.is(source, reads.get(field)))) return cached
        lastInput = state.values
        reads.set(field, source)
        const options = Object.hasOwn(choices, String(source)) ? choices[String(source)] ?? [] : []
        return cached = schemaFor(rule, { ...declaration, name, options }, state.values, locale)
      }
      if (declaration.serverValidation && !rule?.validate) return undefined
      if (draft) {
        if (cached && lastInput === state.values) return cached
        lastInput = state.values
        return cached = getBy(state.values, name) === null && rule?.validate
          ? schemaFor(rule, { ...declaration, name }, state.values, locale)
          : nativeSchema(declaration).optional()
      }
      if (!rule?.validate) return cached ??= schemaFor(rule, declaration, state.values, locale)
      const data = documentAt(state.values, name)
      if (cached && lastInput === state.values) return cached
      lastInput = state.values
      if (cached && !enumerated && [...reads].every(([key, old]) => Object.is(data[key], old))) return cached
      reads.clear()
      enumerated = false
      const tracked = new Proxy(data, {
        set: () => false, deleteProperty: () => false, defineProperty: () => false,
        ownKeys(target) { enumerated = true; return Reflect.ownKeys(target) },
        has(target, key) {
          enumerated = true
          if (typeof key === 'string') reads.set(key, target[key])
          return Reflect.has(target, key)
        },
        get(target, key) {
          if (typeof key === 'string') reads.set(key, target[key])
          return Reflect.get(target, key)
        },
      })
      cached = rule.validate(nativeSchema(declaration), {
        data: tracked, locale, get value() { return getBy(tracked, key) },
      })
      return cached
    }
  }, [declaration, rule, locale, name, key, validate, draft])
  const schema = useSelector(control.store, selectSchema)
  const ref = useCallback((element: HTMLElement | null) => {
    if (element) elements.set(name, element)
    else elements.delete(name)
  }, [elements, name])
  const field = useField({
    form: control, name: nativePath(name),
    listeners: { onChange: ({ fieldApi }) => {
      if (fieldApi.state.meta.errorMap.onServer) clearIssues(name)
    } },
    validators: { ...(schema && { onDynamic: schema }), onChange: ({ value }: { value: unknown }) => {
      const result = validate?.(value)
      return result === true ? undefined : result
    } },
  })
  useEffect(() => {
    if (schema && (blurred || declaration?.optionsFrom && field.state.value != null) && !control.state.submissionAttempts)
      void field.validate('blur')
  }, [schema, blurred, field, field.state.value, control, declaration])
  return {
    field: { value: field.state.value, ref, onBlur: field.handleBlur, onChange: (input: unknown) => {
      if (input && typeof input === 'object' && 'nativeEvent' in input && 'currentTarget' in input) {
        const target = input.currentTarget
        if (target instanceof HTMLInputElement && target.type === 'checkbox') return field.handleChange(target.checked)
        if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement)
          return field.handleChange(target.value)
      }
      field.handleChange(input)
    } },
    fieldState: { invalid: !field.state.meta.isValid, touched: field.state.meta.isTouched, validating: field.state.meta.isValidating },
  }
}

export function FieldBinding({ render, ...props }: Binding & { render(binding: ReturnType<typeof useFieldBinding>): ReactNode }) {
  return render(useFieldBinding(props))
}

export function useRows({ control, name }: Binding) {
  const path = nativePath(name)
  const rows = useField({ form: control, name: path, mode: 'array' })
  const ids = useSelector(control.store, (state): string[] => {
    const items: unknown = getBy(state.values, path)
    if (!Array.isArray(items)) return []
    return items.map((row: unknown) => {
      if (!row || typeof row !== 'object' || !('id' in row) || typeof row.id !== 'string')
        throw new Error('Missing row ID in ' + name)
      return row.id
    })
  }, { compare: evaluate })
  return {
    ids,
    append(value: EditorValues | EditorValues[]) {
      for (const row of Array.isArray(value) ? value : [value]) rows.pushValue(row)
    },
    insert(index: number, value: EditorValues | EditorValues[]) {
      for (const row of Array.isArray(value) ? value : [value]) void rows.insertValue(index++, row)
    },
    remove(indices: number | number[]) {
      for (const index of Array.isArray(indices) ? [...indices].sort((a,b) => b-a) : [indices]) void rows.removeValue(index)
    },
    move: rows.moveValue,
    update: rows.replaceValue,
    replace: rows.handleChange,
  }
}

export function slugListener(fields: readonly DashboardField[], creating = false) {
  return (path: string, value: unknown, api: AnyFormApi) => {
    const prefix = path.slice(0, path.lastIndexOf('.') + 1)
    for (const field of fields) {
      if (field.type !== 'slug' || prefix + field.source !== path) continue
      const mode = api.getFieldValue(prefix + '__slugModes.' + field.name)
      if (mode === 'auto' || creating && !mode && !api.options.defaultValues?.[field.name])
        api.setFieldValue(prefix + field.name, slugify(typeof value === 'string' ? value : ''))
    }
  }
}


export function useFieldPresentation(modelId: string, field: DashboardField, locale?: string) {
  const { control } = useEditorInstance()
  const rule = useContext(DashboardConfigurationContext).modelRules?.[modelId]?.[field.path]
  return useSelector(control.store, state => {
    if (!rule) return undefined
    const data = documentAt(state.values, field.name)
    const context = { data, locale, value: getBy(state.values, field.name) }
    return {
      hidden: rule.hidden?.(context),
      readOnly: !!rule.compute || rule.readOnly?.(context),
      required: rule.validate ? !schemaFor(rule, field, state.values, locale).safeParse(undefined).success : field.required,
    }
  }, { compare: evaluate })
}
