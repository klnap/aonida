import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'
import assert from 'node:assert/strict'
import { generateFacades } from '../../packages/aonida/dist/packages/aonida/src/application/generate-facades.js'
import { Module } from '../../packages/aonida/dist/packages/aonida/src/models/module-definition.js'


/** Exercise a generated facade from an installed consumer directory. */
export async function installedFacades(cwd) {
  const directory = await mkdtemp(join(cwd, '.aonida-generated-contracts-'))
  const generated = join(directory, '.aonida')
  const appFile = join(directory, 'app.config.ts')
  const consumerFile = join(directory, 'consumer.mts')
  try {
    await mkdir(generated)
    await writeFile(join(directory, 'package.json'), JSON.stringify({ type: 'module' }))
    await writeFile(appFile, `import { Config, Model, Module } from 'aonida'
import { text } from 'aonida/fields'

export const catalog = Module({ name: 'catalog', api: { refresh: (sku: string) => sku } })()
export const product = Model({ name: 'product', schema: { sku: text(), title: text() } })
const config = Config({ database: { url: 'postgres://localhost/example' }, models: [product], modules: [catalog] })
export default config
`)
    const catalogModule = Module({ name: 'catalog', api: { refresh: (sku) => sku } })()
    await generateFacades(directory, [catalogModule], [], true, { catalog: catalogModule })
    const outputs = () => Promise.all(['facades.js', 'facades.d.ts', 'dashboard-facades.js', 'dashboard-facades.d.ts']
      .map(file => readFile(join(generated, file), 'utf8')))
    const original = await outputs()
    const runtime = revision => import(pathToFileURL(join(generated, 'facades.js')).href + '?' + revision)
    assert.deepEqual(Object.keys((await runtime(1)).catalog), ['refresh'])
    assert.equal(await generateFacades(directory, [catalogModule], [], true, { catalog: catalogModule }), false)
    assert.deepEqual(await outputs(), original)
    let version = 1
    const source = `import { createApp } from 'aonida'
import config from './app.config.js'
import { catalog } from './.aonida/facades.js'

declare module 'aonida' { interface RegisteredApplication { config: typeof config } }
const app = await createApp(config)
catalog.refresh('SKU-1')
const product = await app.api.create({ model: 'product', data: { sku: 'A', title: 'Book' } })
product.title
app.api.find({ model: 'product' })
app.api.find({ model: 'product', select: { missingField: true } })
const result: string = catalog.refresh('SKU-1')
catalog.refresh(42)
catalog.privateFactory()
void [app, result]
`
    await writeFile(consumerFile, source)
    const service = ts.createLanguageService({
      ...ts.sys,
      getCompilationSettings: () => ({
        strict: true,
        noEmit: true,
        target: ts.ScriptTarget.ESNext,
        module: ts.ModuleKind.NodeNext,
        moduleResolution: ts.ModuleResolutionKind.NodeNext,
        types: ['node'],
      }),
      getScriptFileNames: () => [appFile, consumerFile, join(generated, 'facades.d.ts')],
      getScriptVersion: () => String(version),
      getScriptSnapshot(file) {
        const content = ts.sys.readFile(file)
        return content === undefined ? undefined : ts.ScriptSnapshot.fromString(content)
      },
      getCurrentDirectory: () => directory,
      getDefaultLibFileName: ts.getDefaultLibFilePath,
      useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
    })
    try {
      const facadePosition = source.indexOf('catalog.') + 'catalog.'.length
      const facadeEntries = service.getCompletionsAtPosition(consumerFile, facadePosition, {})?.entries.map(entry => entry.name) ?? []
      assert.equal(facadeEntries.filter(name => name === 'refresh').length, 1, 'catalog.refresh facade completion is missing or duplicated')
      const modelPosition = source.indexOf('product.title') + 'product.'.length
      const modelEntries = service.getCompletionsAtPosition(consumerFile, modelPosition, {})?.entries.map(entry => entry.name) ?? []
      assert.equal(modelEntries.filter(name => name === 'title').length, 1, 'product field completion is missing or duplicated')
      const modelNamePosition = source.indexOf("model: 'product'") + "model: '".length
      const modelNameEntries = service.getCompletionsAtPosition(consumerFile, modelNamePosition, {})?.entries.map(entry => entry.name) ?? []
      assert.equal(modelNameEntries.filter(name => name === 'product').length, 1, 'registered model completion is missing or duplicated')
      const diagnostics = ts.getPreEmitDiagnostics(service.getProgram())
      assert.deepEqual(diagnostics.map(error => [error.file?.fileName, error.start, error.code]), [
        [consumerFile, source.indexOf('missingField'), 2769],
        [consumerFile, source.indexOf('42)'), 2345],
        [consumerFile, source.indexOf('privateFactory'), 2339],
      ])
      const config = await readFile(appFile, 'utf8')
      await writeFile(appFile, config.replace('refresh:', 'publish:'))
      const renamed = Module({ name: 'catalog', api: { publish: sku => sku } })()
      await generateFacades(directory, [renamed], [], true, { catalog: renamed })
      version++
      assert.deepEqual(Object.keys((await runtime(2)).catalog), ['publish'])
      const entries = service.getCompletionsAtPosition(consumerFile, facadePosition, {}).entries
      assert.deepEqual(entries.map(entry => entry.name), ['publish'])
      await writeFile(appFile, config.replace('[product]', '[]').replace('[catalog]', '[]'))
      await generateFacades(directory, [], [], true)
      version++
      assert.equal('catalog' in await runtime(3), false)
      assert.doesNotMatch((await outputs())[1], /catalog/)
      const remaining = service.getCompletionsAtPosition(consumerFile, modelNamePosition, {})?.entries ?? []
      assert.equal(remaining.some(entry => entry.name === 'product'), false)
    } finally {
      service.dispose()
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}
