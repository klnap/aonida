import { access, cp, mkdir, rm } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const source = resolve(root, 'packages/providers/jobs/bullmq/dist')
const target = resolve(root, 'packages/aonida/dist/implementation/jobs-bullmq')

await rm(target, { recursive: true, force: true })
await mkdir(dirname(target), { recursive: true })
await cp(source, target, { recursive: true })

for (const file of ['index.js', 'index.d.ts']) {
  try {
    await access(resolve(target, file))
  } catch {
    throw new Error(`The packed aonida/jobs/bullmq export is missing ${file}.`)
  }
}
