import { Model } from 'aonida'
import { datetime, text } from 'aonida/fields'

export default Model({
  name: 'inventory',
  localization: false,
  timestamps: { createdAt: true, updatedAt: false },
  schema: {
    collectionCode: text(), inventoryNumber: text(), category: text({ index: true }),
    externalId: text({ unique: true }).optional(), archivedAt: datetime().optional(),
  },
  indexes: [
    { on: ['collectionCode', 'inventoryNumber'], unique: true },
    { on: ['category', 'createdAt'], where: { field: 'archivedAt', exists: false } },
  ],
})
