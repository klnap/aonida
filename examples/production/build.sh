# Run from a fresh private directory outside the workspace. Requires Linux Bun.
set -euo pipefail
umask 022
here=$(cd "$(dirname "$0")" && pwd)
: "${IMAGE:?local tag}" "${BUILDER:?local build tag}"
mkdir -m 700 context
cp "$1" context/aonida.tgz
cp "$(command -v bun)" context/bun
cp -r "$here"/../../packages/create-aonida/starter/{src,tsconfig.json,migrations,package.json} context/
cp -r "$here"/../orders/{models,operations,events,orders.module.ts} context/
cp -r "$here"/../orders/migrations/owners context/migrations/
cp "$here"/Migration*.ts context/migrations/orm/
cp "$here"/{*.mjs,*.sh,.dockerignore,compose.yaml,Dockerfile,app.config.ts} context/
cd context
sed -i 's/"aonida": "[^"]*"/"aonida": "file:.\/aonida.tgz"/' package.json
bun install --ignore-scripts --lockfile-only
build() { tar -cf - . | "${ENGINE:-docker}" build --progress=plain "$@" -; }
build --target build -t "$BUILDER"
build -t "$IMAGE"
