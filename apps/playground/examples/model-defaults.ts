import type { AppConfig } from 'aonida'

/** Presentation-only inheritance demo; it does not change model storage or access rules. */
export function withPlaygroundModelDefaults(config: Omit<AppConfig, 'database'>) {
  const modelDefaults = config.defaults?.models
  const existingColumns = modelDefaults?.dashboard?.columns ?? []
  // Only categories and the example module's records share this column.
  const models = config.models.map(model => ({
    ...model,
    inheritDefaults: model.id === 'categories',
  }))
  const modules = (config.modules ?? []).map(module => module.name === 'example'
    ? { ...module, inheritDefaults: true }
    : module)

  return {
    ...config,
    defaults: {
      ...config.defaults,
      models: {
        ...modelDefaults,
        dashboard: {
          ...modelDefaults?.dashboard,
          columns: [
            ...existingColumns.filter(column => column.field !== 'name'),
            { field: 'name', visible: true, width: 'wide' as const },
          ],
        },
      },
    },
    models,
    modules,
  }
}
