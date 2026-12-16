import {readFileSync as read} from 'node:fs'
const origin='http://127.0.0.1:4173'
const get=k=>read('/keys/'+k,'utf8').trim()
for(let i=0;i<100;i++){
 if(await fetch(origin+'/health/ready').then(r=>r.ok,()=>false))break
 await new Promise(r=>setTimeout(r,200))
}
const r=await fetch(origin+'/api/admin/setup',{method:'POST',headers:{origin,'content-type':'application/json',authorization:'Bearer '+get('setup')},body:JSON.stringify({projectName:'Trial',locale:{code:'en'},administrator:{name:'Editor',email:'editor@example.test',password:get('password')}})})
console.log('setup',r.status)
if(!r.ok)process.exit(1)
