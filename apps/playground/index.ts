import { createRuntime } from '@aonida/runtime/internal'
import { config } from './config.js'

const runtime = await createRuntime(config)
console.log('Resolved modules:', runtime.modules.ordered.map(module => module.id))
console.log('Resolved models:', JSON.stringify(runtime.models.getAll(), null, 2))
console.log('Articles extensions:', JSON.stringify(runtime.models.getExtensions('articles'), null, 2))
