import { createAppServices } from 'aonida/internal'
import { config } from './config.js'

const runtime = await createAppServices(config)
console.log('Resolved modules:', runtime.modules.ordered.map(module => module.name))
console.log('Resolved models:', JSON.stringify(runtime.models.getAll(), null, 2))
console.log('Articles extensions:', JSON.stringify(runtime.models.getExtensions('articles'), null, 2))
