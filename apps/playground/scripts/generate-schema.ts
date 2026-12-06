import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRuntime } from '@klnap/cms'
import { generateDrizzleSchemaSource } from '@klnap/database-postgres'
import { config } from '../config.js'

const runtime = await createRuntime(config)
const outputDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '../.generated')
await mkdir(outputDirectory, { recursive: true })
await writeFile(resolve(outputDirectory, 'database-schema.ts'), generateDrizzleSchemaSource(runtime.schema), 'utf8')
await runtime.close()
console.log('Generated apps/playground/.generated/database-schema.ts from CompiledSchema.')
