import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'

test('offline model reports project safe compiled metadata, without invoking field callbacks', () => {
  const cwd = mkdtempSync(join(import.meta.dirname, '../.inspection-'))
  try {
    writeFileSync(
      join(cwd, 'app.config.ts'),
      `
import { Config, Model, Module } from 'aonida'
import { text, email, group, reference } from 'aonida/fields'
import { z } from 'zod'
import { writeFileSync } from 'node:fs'
console.log('private-sentinel')
const customer = Model({
  name:'customer', encrypted:true, allowExtensions:['billing'], localization:'field',
  lifecycle:{drafts:true,revisions:{max:7}},
  schema:{
    email:email({required:true,unique:true,sensitive:true}),
    firstName:text({ required: false,defaultValue:()=>{writeFileSync('called','');return 'private-sentinel'}}),
    profile:group({ required: false,encrypted:false,fields:{note:text({ required: false,encrypted:true,validate:z.string()})}}),
    label:text({ required: false,encrypted:false,localized:true,unique:true,defaultValue:'private-sentinel'}),
    company:reference('customer',{ required: false,encrypted:false}),
    code:text({ required: false,index:true}), region:text({ required: false }),
  }, indexes:[{fields:['code','region'],unique:true}],
})
const contacts=Module({name:'contacts',models:[customer]})
const billing=Module({name:'billing',modules:{required:['contacts']},
  extensions:[{model:'customer',fields:{tax:text({encrypted:false})}}]})
const hidden=Module({name:'hidden',models:[Model({name:'hidden',schema:{title:text({ required: false })}})]})
export default Config({models:[Model({ singleton: true,name:'settings',schema:{title:text({ required: false })}})],
  modules:[contacts,billing,hidden({enabled:false})],
  encryption:{key:Buffer.alloc(32,7).toString('base64')},
  database:{url:'postgres://private-sentinel@127.0.0.1:1/absent'}})
`,
    )
    const invoke = (...args: string[]) =>
      spawnSync('bun', [join(import.meta.dirname, 'cli.ts'), ...args], { cwd, encoding: 'utf8' })
    const json = (expected: number, ...args: string[]) => {
      const result = invoke(...args, '--json')
      expect(result.stderr).toBe('')
      expect(result.stdout).not.toContain('private-sentinel')
      expect(result.stdout).not.toContain(Buffer.alloc(32, 7).toString('base64'))
      expect(result.stdout).not.toContain('\x1b')
      const data = JSON.parse(result.stdout)
      expect(result.status, JSON.stringify(data.diagnostic)).toBe(expected)
      return data
    }
    const list = json(0, 'models:list')
    expect(list).toEqual(json(0, 'models'))
    expect(list.configuration.models.map((m: { name: string }) => m.name)).toEqual([
      'customer',
      'settings',
    ])
    expect(list.configuration.models[1].type).toBe('singleton')
    const model = (...options: string[]) =>
      json(0, 'models:inspect', 'customer', ...options).configuration.models[0]
    expect(model()).toMatchObject({
      module: 'contacts',
      contributors: ['billing'],
      localization: 'field',
      lifecycle: { revisions: { max: 7 } },
      publishing: true,
    })
    expect(model('--field', 'profile.note').audit).toEqual([
      expect.objectContaining({
        encrypted: true,
        origin: 'field',
        validation: true,
        module: 'contacts',
      }),
    ])
    const enc = model('--encryption')
    expect(enc.encryption.fields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'email',
          origin: 'model',
          sensitive: true,
          lookup: 'exact',
          search: false,
        }),
        expect.objectContaining({ path: 'firstName', default: 'initializer' }),
        expect.objectContaining({
          path: 'label',
          origin: 'field',
          encrypted: false,
          uniqueScope: 'locale',
          default: 'static',
        }),
        expect.objectContaining({ path: 'company', supported: false }),
        expect.objectContaining({ path: 'tax', module: 'billing', encrypted: false }),
      ]),
    )
    const indexes = model('--indexes')
    expect(indexes.declaredIndexes).toContainEqual(
      expect.objectContaining({ fields: ['code', 'region'], unique: true }),
    )
    expect(JSON.stringify(indexes)).not.toMatch(/_exact_[a-z0-9]/)
    expect(indexes).toEqual(model('--indexes'))
    for (const args of [
      ['hidden'],
      ['customer', '--field', 'missing'],
      ['customer', '--field'],
      ['customer', '--field', 'code', '--database'],
    ]) {
      expect(json(1, 'models:inspect', ...args).diagnostic.code).toBe('COMMAND_FAILED')
    }
    expect(invoke('models:inspect', '--help').stdout).toContain('--field path')
    const human = invoke('models:inspect', 'customer', '--encryption')
    expect(human.status).toBe(0)
    expect(human.stdout).toContain('profile.note')
    expect(human.stdout + human.stderr).not.toContain('private-sentinel')
    expect(readdirSync(cwd)).toEqual(['app.config.ts'])
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}, 45000)
