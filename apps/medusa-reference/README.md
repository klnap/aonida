# TBD-CMS Medusa reference

This is the native Medusa Dashboard 2.23.1 from the official DTC Starter at commit `2e5004fbb3e053869566f093532aac65a6797fbc`, with Medusa UI pinned to 4.3.1 to match the local visual reference. The Dashboard listens on [127.0.0.1:9000/app](http://127.0.0.1:9000/app). Its native Cloud admin plugin is explicitly pinned to 2.23.1 for Vite resolution in the nested application. It has a dedicated PostgreSQL instance on port 55436 and uses the built-in system payment and manual fulfillment providers. The seed contains fictional customer data. No storefront is needed.

## Start the reference

Use Node 22 and the pinned pnpm version in `package.json`.

```bash
docker start tbd-medusa-reference-postgres
cd apps/backend
MEDUSA_DISABLE_TELEMETRY=true pnpm exec medusa develop --host 127.0.0.1 --port 9000
```

Sign in with the existing admin credentials from the private `.env.admin` file in the application root. Keep that file and the database and backend environment files local, mode 0600. Set `DATABASE_URL` in `apps/backend/.env` to this reference database, never to the CMS database. Set `ADMIN_CORS` and `AUTH_CORS` for the local Dashboard origin and use distinct random values for `JWT_SECRET`, `COOKIE_SECRET` and `MFA_ENCRYPTION_KEY`.

## Initialize an empty reference database

Use an unused container name, host port, and volume if an earlier reference is still running. In an empty local reference environment, save `POSTGRES_USER=medusa_reference`, `POSTGRES_DB=tbd_medusa_reference` and a locally generated URL-safe `POSTGRES_PASSWORD` in the private root `.env` file.

```bash
docker run -d --name tbd-medusa-reference-postgres --restart unless-stopped \
  --env-file .env -p 127.0.0.1:55436:5432 \
  -v tbd-medusa-reference-reinstalled-data:/var/lib/postgresql/data \
  --health-cmd 'pg_isready -U medusa_reference -d tbd_medusa_reference' \
  postgres:17.6-alpine
# Wait until docker inspect reports healthy.
pnpm install --frozen-lockfile
export MEDUSA_DISABLE_TELEMETRY=true
cd apps/backend
pnpm exec medusa db:migrate
pnpm exec medusa exec ./src/scripts/seed-demo-products.ts
pnpm exec medusa exec ./src/scripts/seed-catalog.ts
pnpm exec medusa exec ./src/scripts/seed-reference-details.ts
./scripts/fetch-reference-images.sh
pnpm exec medusa exec ./src/scripts/seed-local-product-images.ts
pnpm exec medusa exec ./src/scripts/seed-orders.ts
pnpm exec medusa exec ./src/scripts/seed-order-lifecycle.ts
pnpm exec medusa exec ./src/scripts/seed-reference-checkout.ts
pnpm exec medusa exec ./src/scripts/seed-reference-operations.ts
source ../../.env.admin
pnpm exec medusa user -e "$REFERENCE_ADMIN_EMAIL" -p "$REFERENCE_ADMIN_PASSWORD"
unset REFERENCE_ADMIN_EMAIL REFERENCE_ADMIN_PASSWORD
```

The migration executes the starter's `initial-data-seed.ts`. The unmodified optional demo script adds the starter's 50-product catalog. The remaining scripts use native Medusa workflows for merchandising, inventory, promotions, regional rules, translations, fictional customers, and order states. The image download script uses the official starter assets. The image seed references the local copies through Medusa's built-in static route, so the browser does not need network access for catalog photography. The stock photos are shared across demonstration products.

To regenerate the official application skeleton, clone [the official DTC starter](https://github.com/medusajs/dtc-starter), fetch the pinned commit above as `refs/heads/main` in a temporary local bare repository, and run the pinned installer against that repository and an empty reference database:

```bash
git clone https://github.com/medusajs/dtc-starter.git "$scratch/dtc-starter"
git init --bare --initial-branch=main "$scratch/dtc-pinned.git"
git -C "$scratch/dtc-pinned.git" fetch "$scratch/dtc-starter" \
  2e5004fbb3e053869566f093532aac65a6797fbc:refs/heads/main
npx create-medusa-app@2.23.1 medusa-reference \
  --repo-url "file://$scratch/dtc-pinned.git" --version 2.23.1 \
  --seed --no-browser --use-pnpm --directory-path "$installation_parent" \
  --db-url "$DATABASE_URL"
```

Set `scratch` and `installation_parent` to separate existing local directories first. Answer **No** to the storefront prompt. Preserve the supplementary scripts, the project lockfile, and the private credential files when regenerating. When using the installer, its migration has already initialized the database. Run the optional official and supplementary seeds afterward.
