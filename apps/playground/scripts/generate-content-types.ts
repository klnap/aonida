import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRuntime } from '@klnap/cms'
import { generateContentTypes } from '@klnap/cms/sdk/typegen'
import { config } from '../config.js'

const { database: _database, ...schemaConfig } = config
const runtime = await createRuntime(schemaConfig)
try {
  // An optional path argument writes the module for a consumer application instead.
  const output = process.argv[2] ? resolve(process.cwd(), process.argv[2]) : resolve(dirname(fileURLToPath(import.meta.url)), '../.generated/cms.generated.ts')
  await mkdir(dirname(output), { recursive: true })
  await writeFile(output, generateContentTypes(runtime.schema, { cursorAvailable: runtime.content.cursorAvailable === true }), 'utf8')
  console.log(`Generated ${output} from the public query schema.`)
} finally {
  await runtime.close()
}
