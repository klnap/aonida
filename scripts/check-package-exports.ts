import { fileURLToPath } from 'node:url'

type PackageManifest = {
  name: string
  exports?: Record<string, string | Record<string, string>>
  bin?: Record<string, string>
}
type PackPreview = { files: { path: string }[] }

const packages = ['packages/aonida', 'packages/sdk', 'packages/create-aonida']
const failures: string[] = []

for (const directory of packages) {
  const cwd = new URL(`../${directory}/`, import.meta.url)
  const manifest: PackageManifest = await Bun.file(new URL('package.json', cwd)).json()
  const preview = Bun.spawnSync(['npm', 'pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: fileURLToPath(cwd),
    stderr: 'inherit',
  })
  if (!preview.success)
    throw new Error(`Could not inspect the package contents of ${manifest.name}`)
  const packs: PackPreview[] = JSON.parse(preview.stdout.toString())
  const pack = packs[0]
  if (packs.length !== 1 || !pack)
    throw new Error(`Expected one package preview for ${manifest.name}`)
  const files = new Set(pack.files.map((file) => file.path))

  for (const file of files) {
    if (/\.(?:test|type-test)\.(?:js|d\.ts|ts|tsx)$/.test(file))
      failures.push(`${manifest.name} includes a test file: ${file}`)
  }

  function requireFile(entry: string, target: string) {
    if (!files.has(target))
      failures.push(`${manifest.name} ${entry} is missing from the package: ${target}`)
  }

  requireFile('license', 'LICENSE')
  if (directory === 'packages/create-aonida')
    requireFile('starter license', 'dist/starter/LICENSE.aonida')
  if (directory === 'packages/aonida') {
    requireFile('redirect attribution', 'dist/third-party/payload-redirect-MIT.txt')
    for (const notice of [
      'CHILLAX-ATTRIBUTION.txt',
      'CIRCLE-FLAGS-LICENSE.txt',
      'LOCALE-CATALOGUE-LICENSE.txt',
      'MEDUSA-LICENSE.txt',
      'SHADCN-LICENSE.txt',
      'fonts/Inter-OFL.txt',
      'fonts/NOTICE.txt',
      'fonts/Roboto-Mono-OFL.txt',
    ])
      requireFile('dashboard attribution', 'dist/packages/aonida/src/dashboard/' + notice)
  }

  for (const [entry, conditions] of Object.entries(manifest.exports ?? {})) {
    const targets = (typeof conditions === 'string' ? [conditions] : Object.values(conditions)).map(
      (target) => target.replace(/^\.\//, ''),
    )
    if (!entry.includes('*')) {
      for (const target of targets) requireFile(entry, target)
      continue
    }

    // Every packed substitution must work under each declared export condition.
    const substitutions = new Set<string>()
    for (const target of targets) {
      const [prefix, suffix] = target.split('*')
      if (prefix === undefined || suffix === undefined || target.split('*').length !== 2) {
        throw new Error(`Expected one wildcard in ${manifest.name} ${entry}: ${target}`)
      }
      for (const file of files) {
        if (
          file.startsWith(prefix) &&
          file.endsWith(suffix) &&
          file.length > prefix.length + suffix.length
        ) {
          substitutions.add(file.slice(prefix.length, file.length - suffix.length))
        }
      }
    }
    if (!substitutions.size) failures.push(`${manifest.name} ${entry} matches no packaged files`)
    for (const value of substitutions) {
      for (const target of targets)
        requireFile(entry.replace('*', value), target.replace('*', value))
    }
  }

  for (const [bin, target] of Object.entries(manifest.bin ?? {})) {
    requireFile(`bin ${bin}`, target.replace(/^\.\//, ''))
  }
  console.log(
    `Checked export and executable targets for ${manifest.name} (${files.size} packaged files)`,
  )
}

if (failures.length) {
  for (const failure of failures) console.error(failure)
  process.exitCode = 1
}
