import { resolveDashboardText as resolve } from '@aonida/runtime/browser'
import type { DashboardBootstrap, DashboardField, DashboardModel } from '@aonida/runtime/dashboard-contract'

type IdentifierLabels = { label: string; description: string }

export function localizeDashboardSchema(bootstrap: DashboardBootstrap, language: string, identifier: IdentifierLabels): DashboardBootstrap {
  return { ...bootstrap, models: bootstrap.models.map(model => localizeModel(model, language, identifier)) }
}

function localizeModel(model: DashboardModel, language: string, identifier: IdentifierLabels): DashboardModel {
  const text = model.dashboardText
  const description = resolve(text?.description, language) ?? model.description
  return {
    ...model,
    label: resolve(text?.label, language) ?? model.label,
    ...(description === undefined ? {} : { description }),
    ...(model.labels ? { labels: {
      singular: resolve(text?.singular, language) ?? model.labels.singular,
      plural: resolve(text?.plural, language) ?? model.labels.plural,
    } } : {}),
    ...(model.admin ? { admin: {
      ...model.admin,
      ...(model.admin.tabs ? { tabs: model.admin.tabs.map(tab => ({
        ...tab,
        label: resolve(tab.dashboardText?.label, language) ?? tab.label,
        ...(resolve(tab.dashboardText?.description, language) ?? tab.description
          ? { description: resolve(tab.dashboardText?.description, language) ?? tab.description } : {}),
      })) } : {}),
      ...(model.admin.columns ? { columns: model.admin.columns.map(column => ({
        ...column,
        ...(column.dashboardText?.label ? { label: resolve(column.dashboardText.label, language) ?? column.label } : {}),
      })) } : {}),
      ...(model.admin.layout ? { layout: model.admin.layout.map(element => element.type === 'heading' ? ({
        ...element,
        label: resolve(element.dashboardText?.label, language) ?? element.label,
        ...(resolve(element.dashboardText?.description, language) ?? element.description ? { description: resolve(element.dashboardText?.description, language) ?? element.description } : {}),
      }) : element.type === 'notice' ? ({
        ...element,
        title: resolve(element.dashboardText?.title, language) ?? element.title,
        body: resolve(element.dashboardText?.body, language) ?? element.body,
      }) : element) } : {}),
    } } : {}),
    fields: model.fields.map(field => localizeField(field, language, identifier)),
  }
}

function localizeField(field: DashboardField, language: string, identifier: IdentifierLabels): DashboardField {
  const text = field.dashboardText
  const defaultIdentifierLabel = field.type === 'identifier' && (!field.label || field.label === 'Identifier' && text?.label === undefined)
  const label = defaultIdentifierLabel ? identifier.label : resolve(text?.label, language) ?? field.label
  const description = resolve(text?.description, language) ?? field.description ?? (field.type === 'identifier' ? identifier.description : undefined)
  const conditionDescription = resolve(text?.conditionDescription, language) ?? field.admin?.conditionDescription
  return {
    ...field,
    ...(label === undefined ? {} : { label }),
    ...(description === undefined ? {} : { description }),
    ...(field.admin ? { admin: {
      ...field.admin,
      ...(conditionDescription === undefined ? {} : { conditionDescription }),
      ...(field.admin.section ? { section: {
        ...field.admin.section,
        label: resolve(field.admin.section.dashboardText?.label, language) ?? field.admin.section.label,
        ...(resolve(field.admin.section.dashboardText?.description, language) ?? field.admin.section.description
          ? { description: resolve(field.admin.section.dashboardText?.description, language) ?? field.admin.section.description } : {}),
      } } : {}),
    } } : {}),
    ...(field.options ? { options: field.options.map(option => ({
      ...option, label: resolve(option.dashboardText?.label, language) ?? option.label,
    })) } : {}),
    ...(field.fields ? { fields: field.fields.map(child => localizeField(child, language, identifier)) } : {}),
    ...(field.blocks ? { blocks: field.blocks.map(block => {
      const label = resolve(block.dashboardText?.label, language) ?? block.label
      const description = resolve(block.dashboardText?.description, language) ?? block.description
      return { ...block, ...(label === undefined ? {} : { label }), ...(description === undefined ? {} : { description }),
        fields: block.fields.map(child => localizeField(child, language, identifier)) }
    }) } : {}),
  }
}
