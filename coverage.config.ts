import { resolve } from 'node:path'
import { defineConfig } from 'vite-plus'
import workspace from './vite.config'
import architecture from './tsconfig.architecture.json'

// Instrument the same source modules across package boundaries. Keep the
// normal compiled-consumer checks separate, including subprocesses.
const alias = Object.entries(architecture.compilerOptions.paths)
  .filter(([name]) => !name.includes('*'))
  .map(([name, [path]]) => ({ find: new RegExp('^' + name + '$'), replacement: resolve(path) }))

export default defineConfig({ ...workspace, resolve: { alias } })
