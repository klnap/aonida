// Run with Bun at the repository root. Stdout is stable JSON for review.
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import * as fields from '../../packages/aonida/src/fields.ts'

const inventory = readFileSync('docs/aonida/field-inventory.md','utf8')
const columns = ['builder','logical','storage','specific','filterSort','search','validation','defaults',
  'sensitive','index','batch','editor','transfer']
const matrix = inventory.split('\n').filter(line => line.startsWith('| `')).map(line => {
  const values = line.split('|').slice(1,-1).map(cell => cell.trim().replaceAll('`',''))
  assert.equal(values.length, columns.length, line)
  return Object.fromEntries(columns.map((key,i)=>[key,values[i]]))
})
assert.deepEqual(matrix.map(row=>row.builder).sort(), Object.keys(fields).sort())
const migrations = [
  ['Model.collection','Model','registry','collection','plain CRUD','preserve effective localization and lifecycle'],
  ['Model.singleton','Model({ singleton: true })','registry','singleton','one identity','preserve existing singleton mapping'],
  ['fields','schema','declarations','model/group/array/association','required','retain field names and order'],
  ['reference(to)','relationship({ model })','content','relationship','single ID','retain target and pair identity'],
  ['reference.many','multiple','content','relationship','false','retain ordering and metadata'],
  ['required: false','.optional()','validation','data field','required','review stored SQL nulls and drafts'],
  ['required: predicate','validate','validation','model','absent','move conditional logic to owning object'],
  ['defaultValue','default','content','eligible fields','absent','validate creation values'],
  ['validate(z, context)','validate({ schema, ...context })','validation','field','absent','review transforms and intrinsic presence'],
  ['slug.source / slug.from','computed','content','slug','resolver required','review historical modes and published URLs'],
  ['indexes.fields','indexes.on','postgres','scalar path','none','compare definitions and preflight duplicates'],
  ['drafts.autosave.interval','drafts.autosave.debounce and maxWait','lifecycle','drafts','800 and 5000 ms','test continuous input'],
  ['lifecycle.revisions.max','lifecycle.revisions.max','lifecycle','history','0 when enabled','0 means unbounded'],
  ['operation hooks','Module.hooks','modules','operation','none','retain transactional registration'],
  ['FieldType','FieldType','registry','extension','explicit storage','verify owner and storage on removal'],
].map(([old,target,owner,scope,initial,review])=>({old,target,owner,scope,initial,review}))
console.log(JSON.stringify({version:1,columns,matrix,migrations},null,2))
