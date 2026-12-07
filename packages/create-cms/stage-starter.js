import { cp, rm } from 'node:fs/promises'

const source = new URL('../../starters/default/', import.meta.url)
const staged = new URL('./dist/starter/', import.meta.url)
await rm(staged, { recursive: true, force: true })
await cp(source, staged, { recursive: true })
