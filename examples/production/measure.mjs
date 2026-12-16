import { readdirSync, appendFileSync } from 'node:fs'
const start = performance.now()
function sample() {
  const { rss, heapUsed, external } = process.memoryUsage()
  const { user, system } = process.cpuUsage()
  appendFileSync('/tmp/process.csv', [
    Math.round(performance.now() - start), rss, heapUsed, external, user, system,
    process.getActiveResourcesInfo().length, readdirSync('/proc/self/fd').length,
    readdirSync('/tmp', { recursive: true }).filter(x => x !== 'process.csv').length,
  ].join(',') + '\n')
}
setInterval(sample, 15000).unref()
