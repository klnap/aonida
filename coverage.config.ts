import { resolve } from 'node:path'
import { defineConfig } from 'vite-plus'
import workspace from './vite.config'
import architecture from './tsconfig.architecture.json'

// Instrument the same source modules across package boundaries. Keep the
// normal compiled-consumer checks separate, including subprocesses.
const alias = Object.entries({
  ...architecture.compilerOptions.paths,
  'aonida/database/postgres': ['./packages/aonida/src/database/postgres/index.ts'],
}).map(([name, paths]) => ({
  find: new RegExp(
    '^' +
      name
        .split('*')
        .map((part) => RegExp.escape(part))
        .join('(.+)') +
      '$',
  ),
  replacement: resolve(paths[0]!).replace('*', '$1'),
}))

export default defineConfig({ ...workspace, resolve: { alias } })
