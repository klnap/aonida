// A tarball consumer with the checkout's installed dependencies, without resolving
// the framework itself from the workspace. Requires a built framework.
import { mkdtempSync, rmSync, mkdirSync, symlinkSync, cpSync, readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'

const framework = resolve('packages/aonida')
const root = mkdtempSync(join(tmpdir(), 'aonida-models-'))
const deps = join(root,'node_modules')
const target = join(deps,'aonida')
try {
  execFileSync('bun',['pm','pack','--destination',root],{cwd:framework})
  const archive = readdirSync(root).find(file=>file.endsWith('.tgz'))
  assert.ok(archive)
  mkdirSync(target,{recursive:true})
  execFileSync('tar',['-xzf',join(root,archive),'--strip-components=1','-C',target])
  const manifest = JSON.parse(readFileSync(join(target,'package.json'),'utf8'))
  for (const name of new Set([...Object.keys(manifest.dependencies),...Object.keys(manifest.peerDependencies), '@types/node'])) {
    const source = [join(framework,'node_modules',name),resolve('node_modules',name)].find(existsSync)
    if (!source && manifest.peerDependenciesMeta?.[name]?.optional) continue
    assert.ok(source,'Missing installed dependency '+name)
    const link = join(deps,name)
    mkdirSync(dirname(link),{recursive:true})
    symlinkSync(source,link,'dir')
  }
  writeFileSync(join(root,'package.json'), JSON.stringify({type:'module'}))
  cpSync(join(framework,'consumer-test/models'),join(root,'models'),{recursive:true})
  const reference = readFileSync(join(target,'dist/docs/model-system.md'),'utf8')
  let count = 0
  for (const [,snippet] of reference.matchAll(/^```ts\n([\s\S]*?)^```/gm))
    writeFileSync(join(root,'models', 'guide-'+ ++count +'.ts'),snippet)
  assert.ok(count > 0)
  execFileSync(resolve('node_modules/.bin/tsc'),['-p','models','--extendedDiagnostics'],{cwd:root,stdio:'inherit'})
  execFileSync('bun',['-e',`
    import config from './models/config.ts'
    import { compileAppSchema } from 'aonida'
    const models = compileAppSchema(config).models
    if (!models.some(m=>m.id==='artifacts' && m.fields[0].dataType==='string')) throw Error('Atlas storage')
    console.log('Packed models',models.map(m=>m.id))
  `],{cwd:root,stdio:'inherit'})
  console.log(archive,'Guide examples',count)
} finally { rmSync(root,{recursive:true,force:true}) }
