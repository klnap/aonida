import { randomBytes } from 'node:crypto'

/** The browser reads the fragment, removes it from history and exchanges it only in the POST body. */
export function shareLanding(frontend: string) {
  const nonce = randomBytes(24).toString('base64')
  const target = new URL('/api/presentation', frontend)
  return new Response(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Shared preview</title></head>
<body><main><h1>Shared preview</h1>
<form action="${target.href}" method="post">
<input type="hidden" name="token">
<label>Password (if required) <input name="password" type="password" autocomplete="off"></label>
<button disabled>Open preview</button>
</form></main>
<script nonce="${nonce}">
const token = location.hash.slice(1)
history.replaceState(null, '', location.pathname)
if (/^NDM1\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$/.test(token)) {
  document.forms[0].elements.token.value = token
  document.querySelector('button').disabled = false
}
</script></body></html>`, { headers: {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'private, no-store',
    'referrer-policy': 'no-referrer',
    'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; form-action ${target.origin}; base-uri 'none'; frame-ancestors 'none'`,
  } })
}
