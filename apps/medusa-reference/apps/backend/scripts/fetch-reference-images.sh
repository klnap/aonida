#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "$0")/.."
dest=static/reference
mkdir -p -- "$dest"
asset_root=https://medusa-public-images.s3.eu-west-1.amazonaws.com
assets=(
  tee-black-front.png tee-black-back.png tee-white-front.png tee-white-back.png
  sweatshirt-vintage-front.png sweatshirt-vintage-back.png
  sweatpants-gray-front.png sweatpants-gray-back.png
  shorts-vintage-front.png shorts-vintage-back.png coffee-mug.png
)
for asset in "${assets[@]}"; do
  if [[ ! -s "$dest/$asset" ]]; then
    temporary=$(mktemp "$dest/.image.XXXXX")
    trap 'rm -f -- "$temporary"' EXIT
    curl --fail --silent --show-error --location --retry 2 --max-time 40 \
      "$asset_root/$asset" --output "$temporary"
    [[ $(file -b --mime-type "$temporary") == image/png ]]
    chmod 644 "$temporary"
    mv -- "$temporary" "$dest/$asset"
    trap - EXIT
  fi
done
