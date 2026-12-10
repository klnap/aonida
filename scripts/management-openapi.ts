// Regenerates docs/management-openapi.json from the shared Management contracts.
import { managementOpenApi } from '../packages/runtime/src/management-openapi.ts'

await Bun.write(new URL('../docs/management-openapi.json', import.meta.url), `${JSON.stringify(managementOpenApi(), null, 2)}\n`)
