# Source trial.sh first. Attribute the exact installed dependency graph and browser bundle.
# Never modify the deployable image. Only the ephemeral inspection container is writable.
test ! -e dashboard-licenses.json
"$engine" run --network none --rm --user 0:0 "$BUILDER" sh -ec '
  mv .aonida/build /tmp/orig
  sed -i "s/emptyOutDir: true/emptyOutDir: true, license: { fileName: \\x27licenses.json\\x27 }/" node_modules/aonida/dist/packages/aonida/src/application/dashboard-build.js
  DATABASE_URL=postgres://127.0.0.1:1/build bun run build >/tmp/log 2>&1
  mv .aonida/build/dashboard/licenses.json /tmp/report
  diff -qr /tmp/orig/dashboard .aonida/build/dashboard >&2
  cat /tmp/report
' >dashboard-licenses.json
"$engine" run --network none -i --rm "$IMAGE" node --input-type=module <inventory.mjs >packages.tsv
"$engine" run --network none -i --rm "$BUILDER" node --input-type=module <inventory.mjs >build-packages.tsv
node --input-type=module <<'JS'
import { readFileSync, writeFileSync } from 'node:fs'
const licenses = JSON.parse(readFileSync('dashboard-licenses.json'))
const names = new Set(licenses.map(row => row.name + '@' + row.version))
const found = new Set()
const runtime = new Set(readFileSync('packages.tsv', 'utf8').trimEnd().split('\n'))
const rows = readFileSync('build-packages.tsv', 'utf8').trimEnd().split('\n').map((line, index) => {
  const [path, version] = line.split('\t')
  const key = path.split('node_modules/').at(-1) + '@' + version
  if (names.has(key)) found.add(key)
  return line + '\t' + (index === 0 ? 'runtime' : runtime.has(line) ? 'yes' : '-') + '\t' + (index === 0 ? 'dashboard_version_match' : names.has(key) ? 'yes' : '-')
})
if (found.size !== names.size || licenses.some(row => !row.text)) throw Error('Review missing packages or license text')
writeFileSync('distribution.tsv', rows.join('\n') + '\n')
console.log(names.size, 'Dashboard packages with license text')
JS
node sbom.mjs >application.cdx.json
