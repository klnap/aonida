import { api, Model, Module, Operation } from 'aonida'
import { text } from 'aonida/fields'
import { z } from 'zod'

export default Module({
  name: 'catalog',
  migrations: new URL('./migrations/', import.meta.url),
  models: [Model({
    name: 'product',
    localization: 'none',
    schema: { title: text({ required: true }) },
  })],
  permissions: { statistics: 'Read catalog statistics' },
  api: {
    statistics: Operation.query({
      management: true,
      input: z.strictObject({}),
      output: z.number(),
      access: { permission: 'catalog:statistics', humanOnly: true },
      run: () => api.count({ model: 'product' }),
    }),
  },
})
