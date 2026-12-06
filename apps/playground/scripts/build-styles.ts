import { copyFile, mkdir, rm } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import tailwindcss from '@tailwindcss/vite'

const appRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))
const outputDirectory = resolve(appRoot, '../../cms/dist/ui')
const fontSourceDirectory = resolve(appRoot, '../../cms/src/ui/fonts')
const fontOutputDirectory = resolve(outputDirectory, 'fonts')
await mkdir(fontOutputDirectory, { recursive: true })
await copyFile(
  resolve(appRoot, '../../cms/src/admin/MEDUSA-LICENSE.txt'),
  resolve(appRoot, '../../cms/dist/admin/MEDUSA-LICENSE.txt'),
)
await Promise.all(['Inter-OFL.txt', 'Roboto-Mono-OFL.txt', 'NOTICE.txt'].map(name => copyFile(resolve(fontSourceDirectory, name), resolve(fontOutputDirectory, name))))
await build({
  configFile: false,
  root: appRoot,
  base: './',
  plugins: [tailwindcss()],
  build: {
    emptyOutDir: false,
    cssCodeSplit: false,
    outDir: outputDirectory,
    rollupOptions: {
      input: resolve(appRoot, 'dashboard/styles-entry.ts'),
      output: {
        entryFileNames: 'styles-build.js',
        assetFileNames: asset => asset.name?.endsWith('.css') ? 'styles.css' : 'fonts/[name][extname]',
      },
    },
  },
})
await rm(resolve(outputDirectory, 'styles-build.js'), { force: true })
console.log('Compiled @klnap/cms/ui/styles.css with the Medusa UI preset and Dashboard sources.')
