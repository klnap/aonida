import ts from 'typescript'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'

const file = resolve('packages/aonida/consumer-test/probe.mts')
const source = `
import { Config, createApp, Model } from 'aonida'
import { text, integer, relationship, withRules } from 'aonida/fields'
type IsAny<T> = 0 extends (1 & T) ? true : false
function requireTyped<T>(value: T, check: IsAny<T> extends true ? never : true) {}
const reviewer = Model({ name: 'reviewer', schema: { active: text(), privateNote: text({ sensitive: true }) } })
const shared = { left: text(), right: integer() }
const record = Model({ name: 'record', schema: shared, validate: ({ schema }) =>
  schema.refine(data => data./*root*/right > 0) })
Model({ internal: true, /*private*/ name: 'sessions', schema: shared })
Model({ singleton: true, /*single*/ name: 'settings', schema: shared })
Model({ name: 'index', schema: shared, timestamps: false, indexes: [{ on: ['/*index*/left'] }] })
Model({ name: 'news', schema: shared, lifecycle: { actions: { /*actions*/delete: false } } })
text().trim()./*text*/min(1)
integer()./*numeric*/max(10)
withRules(shared,{left:{readOnly:({data})=>data./*sibling*/right === 0}})
relationship({ model: 'reviewer', multiple: true, validate: ({ schema }) => schema./*many*/max(5) })
relationship({ model: 'reviewer', validate: ({ schema }) => schema./*one*/trim() })
relationship({ model: reviewer, multiple: true, validate: {
 shared: ({schema}) => schema.min(1),
 server: ({schema,resolve}) => schema.superRefine(async ids => {
    const rows = await resolve(ids,{select:['/*target*/active']})
    const row = rows[0]!
    requireTyped(row.active, true)
    requireTyped(ids, true)
    row./*projection*/active.toUpperCase()
 })
}})
const inventory = Model({ name: 'inventory', timestamps: { createdAt: true }, schema: shared })
const app = await createApp(Config({ models: [inventory, record], defaults: { model: { timestamps: false } } }))
const selected = await app.api.find({ model: '/*models*/inventory', select: { left: true } })
selected.results[0]!./*selected*/left.toUpperCase()
const whole = await app.api.find({ model: 'inventory', sort: '/*sort*/createdAt' })
whole.results[0]!./*clocks*/createdAt.toUpperCase()
Model({ name: 'invalid', internal: true, localization: false, schema: shared })
Model({ name: 'bad', schema: shared, timestamps: false, indexes: [{ on: ['createdAt'] }] })
integer().trim()
relationship({ model: 'reviewer', multiple: true, validate: ({ schema }) => schema.trim() })
app.api.find({ model: 'inventory', sort: 'updatedAt' })
app.api.find({ model: 'record', select: { createdAt: true } })
`
const script = source.replace(/\/\*\w+\*\//g, '')
const service = ts.createLanguageService({
  ...ts.sys,
  getCompilationSettings: () => ({ strict: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022,
    exactOptionalPropertyTypes: true, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, types: ['node'] }),
  getScriptFileNames: () => [file], getScriptVersion: () => '1',
  getScriptSnapshot(p) {
    const content = p === file ? script : ts.sys.readFile(p)
    return content === undefined ? undefined : ts.ScriptSnapshot.fromString(content)
  },
  getDefaultLibFileName: ts.getDefaultLibFilePath, useCaseSensitiveFileNames: () => true,
})
const positions = Object.fromEntries([...source.matchAll(/\/\*(\w+)\*\//g)].map(m=>[m[1],source.slice(0,m.index).replace(/\/\*\w+\*\//g,'').length]))
const checks = {
  private: [['access','indexes','validate'],['localization','timestamps','lifecycle','content','dashboard']],
  single: [['indexes','dashboard'],['upload','orderable','hierarchy']],
  root: [['left','right'],['bad']],
  sibling: [['left','right'],['bad']],
  index: [['left','right'],['createdAt','updatedAt']],
  actions: [['discardDraft','publish','update'],['read']],
  text: [['min','max','optional','trim'],['step']],
  numeric: [['max','nullable'],['trim']],
  many: [['min','max','element'],['trim']],
  one: [['trim','min'],['element']],
  target: [['active'],['privateNote']],
  projection: [['active'],['privateNote','id']],
  models: [['inventory','record'],['reviewer']],
  selected: [['left'],['right','createdAt','id']],
  clocks: [['left','right','createdAt'],['updatedAt']],
  sort: [['left','right','createdAt'],['updatedAt']],
}
let failed = false
const timings = []
for (const [label,[expected,forbidden]] of Object.entries(checks)) {
  const t = performance.now()
  const items = service.getCompletionsAtPosition(file,positions[label],{})?.entries.map(x=>x.name) ?? []
  timings.push(performance.now()-t)
  const missing = expected.filter(k=>!items.includes(k))
  const extra = forbidden.filter(k=>items.includes(k))
  console.log(label,items.length,expected.filter(k=>items.includes(k)),{missing,extra})
  if (missing.length || extra.length) failed = true
}
const hover = ts.displayPartsToString(service.getQuickInfoAtPosition(file,positions.projection)?.displayParts)
const diagnostics = service.getSemanticDiagnostics(file).map(d=>[script.slice(0,d.start).split('\n').length,d.code,ts.flattenDiagnosticMessageText(d.messageText,' ').slice(0,100)])
const invalid = script.slice(0,script.indexOf("Model({ name: 'invalid'")).split('\n').length
console.log(ts.version,hover, diagnostics)
const first = timings.shift()
for (let run = 0; run < 5; run++) for (const label of Object.keys(checks)) {
  const start = performance.now()
  service.getCompletionsAtPosition(file, positions[label], {})
  timings.push(performance.now()-start)
}
timings.sort((a,b)=>a-b)
console.log('First request ms',first,'warm requests',timings.length,'p50 ms', timings[Math.ceil(timings.length*.5)-1],
  'p95 ms',timings[Math.ceil(timings.length*.95)-1])
service.dispose()
assert.deepEqual([...new Set(diagnostics.map(d=>d[0]))],[invalid, invalid+1, invalid+2, invalid+3, invalid+4, invalid+5])
assert.match(hover,/active: string/)
assert.equal(failed,false)
