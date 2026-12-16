import { readFileSync } from 'node:fs'
import { perspectives } from './behavior.mjs'
const input = process.argv[2] ?? 'coverage/source/coverage-final.json'
console.log(
  JSON.stringify(perspectives(JSON.parse(readFileSync(input, 'utf8')), process.cwd()), null, 2),
)
