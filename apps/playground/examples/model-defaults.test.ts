import { compileAppSchema } from 'aonida'
import { expect, test } from 'vite-plus/test'
import { config } from '../config.js'
import { withPlaygroundModelDefaults } from './model-defaults.js'

test('the Playground column default applies only to models with a name field', () => {
  const baseline = compileAppSchema(config)
  const demo = compileAppSchema(withPlaygroundModelDefaults(config))
  expect(demo.models.map(model => model.id)).toEqual(baseline.models.map(model => model.id))
  for (const id of ['categories', 'example-records']) {
    expect(demo.models.find(model => model.id === id)?.admin?.columns)
      .toEqual([{ field: 'name', visible: true, width: 'wide' }])
  }
  for (const model of baseline.models) {
    if (model.id === 'categories' || model.id === 'example-records') continue
    expect(demo.models.find(item => item.id === model.id)?.admin).toEqual(model.admin)
  }
  expect(config.defaults).toBeUndefined()
})
