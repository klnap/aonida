import { createClient } from '@aonida/sdk'
import { table } from '@aonida/cms'
import type { Module } from '@aonida/cms'
import { StructuredTable } from '@aonida/cms/ui/table'
import type { ContentSchema } from './.generated/cms.generated.js'

const client = createClient<ContentSchema>({ url: 'https://cms.example.test' })
const moduleComposedField = table({ name: 'moduleTable', columns: [{ name: 'amount', type: 'number', label: 'Amount' }] })
const consumerModule: Module = { id: 'consumer-table-example', models: [{ id: 'table-example', localization: 'none', fields: [moduleComposedField] }] }
void moduleComposedField
void consumerModule
void StructuredTable

async function verifyGeneratedTableTypes() {
  const product = await client.findById({ collection: 'products', id: 'doc_00000000000000000000000000', select: { sizeChart: true } })
  const width = product?.sizeChart?.rows[0]?.cells.width
  const typedWidth: number | null | undefined = width
  void typedWidth

  const dynamic = await client.findById({ collection: 'products', id: 'doc_00000000000000000000000000', select: { specifications: true } })
  const columnType = dynamic?.specifications?.columns[0]?.type
  const runtimeColumnType: string | undefined = columnType
  void runtimeColumnType

  // @ts-expect-error Table content is a complete value, not a nested query tree.
  await client.findById({ collection: 'products', id: 'doc_00000000000000000000000000', select: { specifications: { columns: true } } })
}

void verifyGeneratedTableTypes
