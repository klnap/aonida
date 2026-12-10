import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const begin = '<!-- BEGIN:aonida-agent-rules -->'
const end = '<!-- END:aonida-agent-rules -->'

const managedBlock = `${begin}
## aonida. — Version-matched documentation

Before implementing aonida-related functionality, consult the documentation bundled with the installed framework version.

Documentation: \`node_modules/@aonida/cms/dist/docs/\`

Update this managed section with \`bun run aonida agents:update\` after changing the installed aonida framework version.
${end}`

export async function updateAgentRules(directory = process.cwd()): Promise<void> {
  const filename = resolve(directory, 'AGENTS.md')
  let current: string
  try {
    current = await readFile(filename, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    await writeFile(filename, `${managedBlock}\n`, { flag: 'wx' })
    return
  }

  const start = current.indexOf(begin)
  const endStart = current.indexOf(end)
  if (start === -1 && endStart === -1) {
    const separator = current.length === 0 ? '' : current.endsWith('\n\n') ? '' : current.endsWith('\n') ? '\n' : '\n\n'
    await writeFile(filename, `${current}${separator}${managedBlock}\n`)
    return
  }
  if (start === -1 || endStart === -1 || current.indexOf(begin, start + begin.length) !== -1 || current.indexOf(end, endStart + end.length) !== -1 || start > endStart) {
    throw new Error('AGENTS.md has malformed or duplicate aonida managed-section markers; edit it manually before updating.')
  }

  const finish = endStart + end.length
  const updated = `${current.slice(0, start)}${managedBlock}${current.slice(finish)}`
  if (updated !== current) await writeFile(filename, updated)
}
