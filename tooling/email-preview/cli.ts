import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { buildCaptures, page } from './render.js'

const output = process.argv[2] ? resolve(process.argv[2]) : await mkdtemp('/tmp/aonida-email-preview-')
const captures = await buildCaptures()
await mkdir(output, { recursive: true })
await writeFile(resolve(output, 'index.html'), page(captures), { mode: 0o600, flag: 'wx' })
await writeFile(resolve(output, 'captures.json'), JSON.stringify(captures, null, 2), { mode: 0o600, flag: 'wx' })
process.stdout.write(`Wrote ${captures.length} synthetic renders to ${output}\n`)
