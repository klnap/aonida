import { useEditorView, useEditorInstance } from './editor-form.js'
import { Page } from '../layouts/page.js'
import { Children, createContext, isValidElement, useContext, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { DashboardField } from 'aonida/contracts/dashboard'
import { Tabs as Controls } from '../components/ui/tabs.js'
import { Button } from '../components/ui/button.js'
import { useActiveField, useForm } from './view-state.js'

type Content = { children?: ReactNode }
type SectionProps = Content & { title?: ReactNode }
type Override = { renderDefault(): ReactNode }
type Scope = {
  fields: readonly DashboardField[]
  renderField(field: DashboardField): ReactNode
  fallback: ReactNode
}
export const Composition = createContext<ReactNode>(undefined)
const ScopeContext = createContext<Scope | null>(null)
const Replacement = createContext<{ name: string; render(props: Override): ReactNode } | null>(null)

export function Composer({ fields, renderField, children }: Content & Omit<Scope, 'fallback'>) {
  const body = useContext(Composition)
  return <Composition.Provider value={undefined}>
    <ScopeContext.Provider value={{ fields, renderField, fallback: children }}>
      {body ?? children}
    </ScopeContext.Provider>
  </Composition.Provider>
}

function useScope() {
  const scope = useContext(ScopeContext)
  if (!scope) throw new Error('Form fields require a parent form')
  return scope
}

// Called inside the evaluated field scope, after visibility and permission checks.
export function FieldContent({ field, disabled, children }: Content & { field: DashboardField; disabled: boolean }) {
  const { control } = useEditorInstance()
  const name = field.name
  const override = useContext(Replacement)
  if (!override || (override.name !== name && !name.endsWith('.' + override.name))) return children
  return <control.AppField name={name}>{api => {
    Object.assign(api, { presentation: { field, disabled } })
    return <Replacement.Provider value={null}>{override.render({ renderDefault: () => children })}</Replacement.Provider>
  }}</control.AppField>
}

type FieldProps = { name: string; render?(props: Override): ReactNode }
export function Field({ name, render }: FieldProps) {
  const { fields, renderField } = useScope()
  const field = fields.find(f => f.name === name)
  if (!field) throw new Error('Unknown form field ' + name)
  if (field.admin?.hidden) return null
  const control = renderField(field)
  return render ? <Replacement.Provider value={{ name: field.name, render }}>{control}</Replacement.Provider> : control
}

export function Fields({ names }: { names?: readonly string[] }) {
  const scope = useScope()
  return names ? names.map(name => <Field key={name} name={name} />) : scope.fallback
}

export function Group({ name, children }: Content & { name: string }) {
  const scope = useScope()
  const field = scope.fields.find(item => item.name === name)
  if (field?.type !== 'group') throw new Error('Expected group ' + name)
  if (children === undefined) return <Field name={name} />
  return <Field name={name} render={() => <GroupFields field={field}>{children}</GroupFields>} />
}

function GroupFields({ field, children }: Content & { field: DashboardField }) {
  const { renderField } = useScope()
  const readOnly = !!useActiveField()?.disabled || !!field.admin?.readOnly
  const fields = field.fields ?? []
  const child = (item: DashboardField) => renderField({ ...item, name: field.name + '.' + item.name,
    path: field.path + '.' + item.name, readOnly: readOnly || !!item.readOnly })
  return <ScopeContext.Provider value={{ fields, renderField: child, fallback: fields.filter(f => !f.admin?.hidden).map(child) }}>
    {children}
  </ScopeContext.Provider>
}

export function ArrayField(props: FieldProps) {
  const field = useScope().fields.find(f => f.name === props.name)
  if (field?.type !== 'array') throw new Error('Expected array ' + props.name)
  return <Field {...props} />
}

export function Header({ children }: Content) { return <header className="flex items-center gap-2">{children}</header> }
export function Footer({ children }: Content) { return <footer className="flex justify-end gap-2 lg:col-span-full">{children}</footer> }
export function Row({ children }: Content) { return <div className="grid gap-3 sm:grid-flow-col sm:auto-cols-fr">{children}</div> }
export function Section({ title, children }: SectionProps) {
  return <section className="grid gap-3 rounded-lg bg-ui-bg-base p-4 shadow-elevation-card-rest">
    {title && <h3 className="txt-medium-plus">{title}</h3>}{children}
  </section>
}
export function Collapsible({ title, children }: SectionProps) { return <details><summary>{title}</summary>{children}</details> }

export function Submit({ children }: Content) {
  const { t } = useTranslation('dashboard')
  const state = useEditorView()
  if (!state) throw new Error('Submit requires a form')
  return <Button type="button" disabled={state.readOnly || state.locked}
    onClick={() => void state.submit().catch(() => undefined)}>{children ?? t('common.actions.save')}</Button>
}

export function Reset({ children }: Content) {
  const { t } = useTranslation('dashboard')
  const { reset } = useEditorInstance()
  const state = useEditorView()
  return <Button type="button" variant="secondary" disabled={!state || state.readOnly || state.locked}
    onClick={() => reset()}>{children ?? t('common.actions.discard')}</Button>
}

export function Errors() {
  const { errors } = useForm()
  const messages = (value: unknown): string[] => {
    if (!value || typeof value !== 'object') return []
    if ('message' in value && typeof value.message === 'string') return [value.message]
    return Object.entries(value).flatMap(([key, child]) => key === 'ref' ? [] : messages(child))
  }
  const issues = messages(errors)
  return issues.length ? <ul role="alert">{issues.map((message, index) => <li key={index}>{message}</li>)}</ul> : null
}

type TabProps = Content & { label: ReactNode; value?: string }
function Item({ children }: TabProps) { return children }
function TabGroup({ children }: Content) {
  const items = Children.toArray(children).map((child, index) => {
    if (!isValidElement<TabProps>(child) || child.type !== Item) throw new Error('Expected Tabs.Item')
    return { ...child.props, value: child.props.value ?? String(index) }
  })
  if (!items.length) return null
  return <Controls defaultValue={items[0]!.value}>
    <Controls.List>{items.map(item => <Controls.Trigger key={item.value} value={item.value}>{item.label}</Controls.Trigger>)}</Controls.List>
    {items.map(item => <Controls.Content key={item.value} value={item.value} keepMounted>{item.children}</Controls.Content>)}
  </Controls>
}
export const Tabs = Object.assign(TabGroup, { Item })

type Region = readonly (string | { tabs: readonly { label: string; fields: readonly string[] }[] })[]
export interface ComposerConfig { main: Region; aside?: Region }
export function Layout({ config }: { config: ComposerConfig }) {
  const region = (items: Region) => items.map((item, index) => typeof item === 'string' ? <Field key={item} name={item} /> :
    <Tabs key={index}>{item.tabs.map(tab => <Tabs.Item key={tab.label} label={tab.label}><Fields names={tab.fields} /></Tabs.Item>)}</Tabs>)
  return <Page><Page.Main>{region(config.main)}</Page.Main>{!!config.aside?.length && <Page.Aside>{region(config.aside)}</Page.Aside>}</Page>
}
