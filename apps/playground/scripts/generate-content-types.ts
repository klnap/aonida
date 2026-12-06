import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRuntime } from '@klnap/cms'
import { generateContentTypes } from '@klnap/cms/sdk/typegen'
import { config } from '../config.js'

const { database: _database, ...schemaConfig } = config
const runtime = await createRuntime(schemaConfig)
try {
  const output = resolve(dirname(fileURLToPath(import.meta.url)), '../.generated/cms.generated.ts')
  await mkdir(dirname(output), { recursive: true })
  await writeFile(output, generateContentTypes(runtime.schema, { cursorAvailable: runtime.content.cursorAvailable === true }), 'utf8')
  console.log('Generated apps/playground/.generated/cms.generated.ts from the public query schema.')
} finally {
  await runtime.close()
}
