# Presentation local test

Run commands from the workspace root with Bun, Node, Docker and OpenSSL. Use a disposable local environment only. The regression server binds to loopback and signs every visitor in as a synthetic administrator. Do not expose it through a tunnel.

```sh
bun install --frozen-lockfile
bun run build
bun run --filter @aonida/next build
bun run --cwd apps/playground build:dashboard
export POSTGRES_PASSWORD="$(openssl rand -hex 18)"
export MY_CUSTOM_SECRET="$(openssl rand -hex 24)"
export AONIDA_TEST_POSTGRES_HOST=127.0.0.1:55433
export AONIDA_TEST_POSTGRES_ADMIN_URL="postgres://postgres:$POSTGRES_PASSWORD@$AONIDA_TEST_POSTGRES_HOST/postgres"
docker run --rm -d --name aonida-644 -p 127.0.0.1:55433:5432 -e POSTGRES_PASSWORD postgres:18
until docker exec aonida-644 pg_isready -U postgres; do sleep 1; done
bun run --cwd examples/presentation build
bun run --cwd examples/presentation start &
web=$!
(cd apps/playground && exec bun scripts/dashboard-regression.ts --presentation) &
cms=$!
```

Wait for the fixture to print three IDs in order, for the article, category and second article. The fixture creates a separate database, applies the Playground migrations, seeds two published translations of one article and creates an administrator. The Polish article is “Original Polish” at /artykuly/moj-artykul and the English article is “Original English” at /articles/my-article. The second article is a Polish draft called “Other document” at /artykuly/inny-artykul. The seeded category “Browser category” has Presentation disabled.

```sh
read -r id category other
# Paste the three space-separated IDs and press Enter.
node examples/presentation/check.mjs "$id"
printf 'http://127.0.0.1:4144/dashboard/articles/%s?locale=pl&stage=draft\n' "$id"
```

1. Open the printed Dashboard URL in Chromium. Click Presentation in the article toolbar. Check the iframe for the Polish title and draft indicator.
2. Click the title. Edit Title in Fields. Wait for autosave, check the new title in the iframe and verify the cursor stays in the field.
3. Switch the article locale to English and reopen Presentation. Check the English path and title.
4. Open http://127.0.0.1:3144/artykuly/moj-artykul in a separate clean browser profile. Reload twice. The original published title and render counter should remain unchanged.
5. Create a share link and open it in a fresh profile. Confirm the preview has no Inspector. Revoke the link and reload.
6. Open Categories and choose Browser category. Verify the document toolbar has no Presentation button. The site-wide button stays visible.
7. Reopen the Polish article in Presentation and click Other document in the iframe. Confirm that Fields shows the second article and the perspective stays Draft.

To automate the browser checks, use an installed Playwright module and Chromium executable. Run on a fresh fixture. The test changes the Polish draft.

```sh
export AONIDA_DASHBOARD_PLAYWRIGHT_MODULE=/absolute/path/to/playwright/index.mjs
export AONIDA_DASHBOARD_CHROMIUM=/absolute/path/to/chrome
node examples/presentation/browser.mjs "$id" "$category" "$other"
```

The POST redirect uses 303 so the browser follows it with GET and leaves the token out of the article request. A 307 would repeat the POST body. The example uses a server-only fixture reader restricted to two seeded articles.

Stop both processes and remove the disposable PostgreSQL container when done.

```sh
kill -TERM "$cms" "$web"
wait "$cms"
docker stop aonida-644
```

## Optional frame restrictions

For a frontend that may be framed only by its Dashboard, Next.js supports a static headers declaration. This example applies to all routes, including public pages. Replace the origin before use.

```js
async function headers() {
  return [{ source: '/:path*', headers: [
    { key: 'Content-Security-Policy', value: "frame-ancestors https://dashboard.example.com" },
  ] }]
}
```
