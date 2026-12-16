# Source trial.sh first. Attribute the exact installed dependency graph and browser bundle.
# Never modify the deployable image. Only the ephemeral inspection container is writable.
test ! -e dashboard-licenses.json
"$engine" run --network none --rm "$IMAGE" sh -ec 'test ! -e /usr/local/lib/node_modules/npm && ! command -v npm && ! command -v npx'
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
const runtime = new Set(readFileSync('packages.tsv', 'utf8').trimEnd().split('\n').slice(1))
const rows = readFileSync('build-packages.tsv', 'utf8').trimEnd().split('\n').map((line, index) => {
  const [path, version] = line.split('\t')
  const key = path.split('node_modules/').at(-1) + '@' + version
  if (names.has(key)) found.add(key)
  return line + '\t' + (index === 0 ? 'runtime' : runtime.delete(line) ? 'yes' : '-') + '\t' + (index === 0 ? 'dashboard_version_match' : names.has(key) ? 'yes' : '-')
})
if (runtime.size) throw Error("Runtime packages absent or changed in builder: " + [...runtime].join(", "))
if (found.size !== names.size || licenses.some(row => !row.text)) throw Error('Review missing packages or license text')
writeFileSync('distribution.tsv', rows.join('\n') + '\n')
console.log(names.size, 'Dashboard packages with license text')
JS
cat runtime-policy.mjs runtime-graph.mjs | "$engine" run --network none -i --rm "$IMAGE" node --input-type=module >runtime-graph.json
node sbom.mjs >application.cdx.json
node sbom.mjs | cmp - application.cdx.json
"$engine" image inspect --format '{{.Id}} {{.Size}}' "$IMAGE" >image.txt
"$engine" run --network none --rm "$IMAGE" node --version >>image.txt
"$engine" run --network none --rm "$IMAGE" dpkg-query -W >os-packages.tsv
"$engine" run --network none --rm "$IMAGE" sh -ec 'find .aonida/build/dashboard -type f -exec sha256sum {} + | LC_ALL=C sort' >dashboard.sha256
test -s dashboard.sha256
sha256sum dashboard.sha256 aonida.tgz bun.lock dashboard-licenses.json packages.tsv build-packages.tsv distribution.tsv runtime-graph.json application.cdx.json image.txt os-packages.tsv >inspection.sha256
