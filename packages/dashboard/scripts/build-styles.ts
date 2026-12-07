import { copyFile, mkdir, rm } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import tailwindcss from '@tailwindcss/vite'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const outputDirectory = resolve(root, 'dist')
const fontSourceDirectory = resolve(root, 'src/assets/fonts')
const fontOutputDirectory = resolve(outputDirectory, 'fonts')
await mkdir(fontOutputDirectory, { recursive: true })
await copyFile(resolve(root, 'src/assets/MEDUSA-LICENSE.txt'), resolve(outputDirectory, 'MEDUSA-LICENSE.txt'))
await copyFile(resolve(root, "src/assets/SHADCN-LICENSE.txt"), resolve(outputDirectory, "SHADCN-LICENSE.txt"))
await Promise.all([
  ['favicon.svg', 'favicon.svg'],
  ['aonida-wordmark-light.svg', 'aonida-wordmark-light.svg'],
  ['aonida-wordmark-dark.svg', 'aonida-wordmark-dark.svg'],
  ['CHILLAX-ATTRIBUTION.txt', 'CHILLAX-ATTRIBUTION.txt'],
].map(([source, destination]) => copyFile(resolve(root, `src/assets/${source}`), resolve(outputDirectory, destination))))
await Promise.all(['Inter-OFL.txt', 'Roboto-Mono-OFL.txt', 'NOTICE.txt'].map(name => copyFile(resolve(fontSourceDirectory, name), resolve(fontOutputDirectory, name))))
await build({
  configFile: false,
  root,
  base: './',
  plugins: [tailwindcss()],
  build: {
    emptyOutDir: false,
    cssCodeSplit: false,
    outDir: outputDirectory,
    rollupOptions: {
      input: resolve(root, 'scripts/styles-entry.ts'),
      output: {
        entryFileNames: 'styles-build.js',
        assetFileNames: asset => asset.name?.endsWith('.css') ? 'styles.css' : 'fonts/[name][extname]',
      },
    },
  },
})
await rm(resolve(outputDirectory, 'styles-build.js'), { force: true })
console.log('Compiled @aonida/dashboard/styles.css with the Medusa UI preset and Dashboard sources.')
