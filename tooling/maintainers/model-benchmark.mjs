import { compileAppSchema } from '../../packages/aonida/src/application/app-services.ts'
import config from '../../packages/aonida/consumer-test/models/config.ts'
import { validateCandidate } from '../../packages/aonida/src/models/validation.ts'
import { computedValues } from '../../packages/aonida/src/models/field-dependencies.ts'
import { statSync } from 'node:fs'

async function measure(operation, count, run) {
  for (let i=0;i<10;i++) await run()
  const samples = []
  for (let i=0;i<count;i++) {
    const start = performance.now()
    await run()
    samples.push(performance.now()-start)
  }
  samples.sort((a,b)=>a-b)
  const percentile = q => samples[Math.ceil(count*q)-1]
  console.log({operation,count,p50ms:percentile(.5),p95ms:percentile(.95)})
}
const { models } = compileAppSchema(config)
const fields = models.find(m=>m.id==='articles').fields
const reservations = models.find(m=>m.id==='reservations')
console.log({version:Bun.version, models:models.length,fields:models.reduce((n,m)=>n+m.fields.length,0),
  declarations:statSync('packages/aonida/dist/packages/aonida/src/models/declarations.d.ts').size})
await measure('compile',100,()=>compileAppSchema(config))
await measure('computed slug',1000,()=>computedValues(fields,{title:'Muzeum Łódź'},'pl'))
await measure('candidate assertions without database',500,()=>validateCandidate(reservations,{
  code:'A123',seats:8, externalCode:null,minGuests:1,maxGuests:8,organizer:'one',attendees:['two','three'],
},'create'))
