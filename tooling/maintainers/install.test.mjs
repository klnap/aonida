import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { expect, test } from 'vite-plus/test'

function checkInstall(manifest, path) {
  if (
    manifest.trustedDependencies !== undefined &&
    (!Array.isArray(manifest.trustedDependencies) || manifest.trustedDependencies.length)
  )
    throw Error(path + ' expands install trust. Review before changing the workspace policy.')
  for (const hook of [
    'preinstall',
    'install',
    'postinstall',
    'preprepare',
    'prepare',
    'postprepare',
  ]) {
    if (manifest.scripts?.[hook])
      throw Error(path + ' runs ' + hook + '. Use an explicit build task.')
  }
}

test('workspace and starter manifests do not expand install trust', () => {
  const paths = execFileSync('git', ['ls-files', '-z', '*package.json'], {
    encoding: 'utf8',
  }).split('\0')
  expect(paths).toContain('packages/create-aonida/starter/package.json')
  for (const path of paths) {
    if (/^(?:package\.json$|packages\/|apps\/(?:playground|web)\/)/.test(path))
      checkInstall(JSON.parse(readFileSync(path, 'utf8')), path)
  }
  expect(() => checkInstall({ trustedDependencies: ['fixture'] }, 'fixture')).toThrow('trust')
  expect(() => checkInstall({ scripts: { postinstall: 'node fixture' } }, 'fixture')).toThrow(
    'postinstall',
  )
  checkInstall({ trustedDependencies: [], scripts: { build: 'tsc' } }, 'fixture')
})
