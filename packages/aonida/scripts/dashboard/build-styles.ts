import { copyFile, cp, mkdir, rm } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite-plus'
import tailwindcss from '@tailwindcss/vite'

const packageRoot = fileURLToPath(new URL('../../', import.meta.url))
const sourceDirectory = resolve(packageRoot, 'src/dashboard')
const outputDirectory = resolve(packageRoot, 'dist/packages/aonida/src/dashboard')
const fontOutputDirectory = resolve(outputDirectory, 'fonts')
await mkdir(fontOutputDirectory, { recursive: true })
await copyFile(resolve(sourceDirectory, 'assets/MEDUSA-LICENSE.txt'), resolve(outputDirectory, 'MEDUSA-LICENSE.txt'))
await copyFile(resolve(sourceDirectory, "assets/SHADCN-LICENSE.txt"), resolve(outputDirectory, "SHADCN-LICENSE.txt"))
await Promise.all([
  ['favicon.svg', 'favicon.svg'],
  ['aonida-wordmark-light.svg', 'aonida-wordmark-light.svg'],
  ['aonida-wordmark-dark.svg', 'aonida-wordmark-dark.svg'],
  ['CHILLAX-ATTRIBUTION.txt', 'CHILLAX-ATTRIBUTION.txt'],
  ['CIRCLE-FLAGS-LICENSE.txt', 'CIRCLE-FLAGS-LICENSE.txt'],
  ['LOCALE-CATALOGUE-LICENSE.txt', 'LOCALE-CATALOGUE-LICENSE.txt'],
].map(([source, destination]) => copyFile(resolve(sourceDirectory, `assets/${source}`), resolve(outputDirectory, destination))))
await cp(resolve(sourceDirectory, 'assets/locale-flags'), resolve(outputDirectory, 'assets/locale-flags'), { recursive: true })
for (const file of ['Inter-OFL.txt', 'Roboto-Mono-OFL.txt', 'NOTICE.txt']) {
  await copyFile(resolve(sourceDirectory, 'assets/fonts', file), resolve(fontOutputDirectory, file))
}
await build({
  configFile: false,
  root: sourceDirectory,
  base: './',
  plugins: [tailwindcss()],
  build: {
    emptyOutDir: false,
    cssCodeSplit: false,
    outDir: outputDirectory,
    rollupOptions: {
      input: fileURLToPath(new URL('./styles-entry.ts', import.meta.url)),
      output: {
        entryFileNames: 'styles-build.js',
        assetFileNames: asset => asset.name?.endsWith('.css') ? 'styles.css' : 'fonts/[name][extname]',
      },
    },
  },
})
await rm(resolve(outputDirectory, 'styles-build.js'), { force: true })
console.log('Compiled Dashboard stylesheet with Dashboard design tokens.')
