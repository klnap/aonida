import assert from 'node:assert/strict'

const cms = 'http://127.0.0.1:4144'
const web = 'http://127.0.0.1:3144'
const documentId = process.argv[2]
assert.ok(documentId, 'Specify the article ID printed by the isolated fixture')

async function manage(input, status = input.action === 'issue' ? 201 : 200) {
  const response = await fetch(cms + '/api/admin/presentation', {
    method: 'POST', headers: { origin: cms, 'content-type': 'application/json' },
    body: JSON.stringify(input),
  })
  assert.equal(response.status, status, 'Management ' + input.action)
  return response.json()
}
const post = (token, password) => fetch(web + '/api/presentation', {
  method: 'POST', redirect: 'manual', headers: { origin: cms },
  body: new URLSearchParams({ token, ...(password && { password }) }),
})
const get = async (path, cookie = '') => {
  const response = await fetch(web + path, { headers: { cookie } })
  assert.equal(response.status, 200)
  const html = await response.text()
  const renders = html.match(/<output>(\d+)<\/output>/)?.[1]
  assert.ok(renders, 'Expected a server-rendered counter')
  return { html, renders, cache: response.headers.get('cache-control') }
}
const request = { action: 'issue', mode: 'live', model: 'articles', documentId, perspective: 'draft' }
function session(response) {
  const cookies = response.headers.getSetCookie()
  assert.ok(cookies.some(value => value.startsWith('__prerender_bypass=')))
  const cookie = cookies.find(value => value.startsWith('aonida-presentation='))
  for (const attr of ['HttpOnly', 'Secure', 'SameSite=None', 'Path=/']) assert.ok(cookie?.toLowerCase().includes(attr.toLowerCase()), attr)
  return cookies.map(value => value.split(';')[0]).join('; ')
}
for (const [locale, path] of [['pl', '/artykuly/moj-artykul'], ['en', '/articles/my-article']]) {
  const before = await get(path)
  assert.match(before.html, /published slot/)
  assert.match(before.html, /<header>Layout .*published/)
  assert.equal((await get(path)).renders, before.renders)
  const { token } = await manage({ ...request, locale })
  assert.equal((await post(token + 'x')).status, 403)
  const redirect = await post(token)
  assert.equal(redirect.status, 303)
  assert.equal(new URL(redirect.headers.get('location')).pathname, path)
  assert.equal(redirect.headers.get('referrer-policy'), 'no-referrer')
  assert.equal((await post(token)).status, 403)
  const cookie = session(redirect)
  const a = await get(path, cookie)
  const b = await get(path, cookie)
  assert.notEqual(a.renders, b.renders)
  assert.match(a.html, /draft slot/)
  assert.match(a.html, /<header>Layout .*draft/)
  assert.match(a.html, /no-referrer/)
  assert.match(a.cache, /no-store/)
  const after = await get(path)
  assert.equal(after.renders, before.renders)
  assert.doesNotMatch(after.html, /draft slot/)
  const published = await manage({ ...request, mode: 'published', perspective: 'published', locale })
  const liveSite = await post(published.token)
  assert.equal(liveSite.status, 303)
  assert.equal(new URL(liveSite.headers.get('location')).pathname, path)
  assert.ok(!liveSite.headers.getSetCookie().some(value => value.startsWith('aonida-presentation=NDS2')))
  console.log(locale, 'redirect, replay, draft freshness and public cache passed')
}
const share = await manage({ ...request, locale: 'pl', mode: 'share', password: 'example', useLimit: 1 })
assert.equal((await post(share.token, 'wrong')).status, 403)
const preview = session(await post(share.token, 'example'))
assert.equal((await post(share.token, 'example')).status, 403)
const shared = await get('/artykuly/moj-artykul', preview)
assert.match(shared.html, /draft slot/)
assert.doesNotMatch(shared.html, /[\u2063]/u)
await manage({ action: 'revoke', jti: share.jti })
const expired = await fetch(web + '/artykuly/moj-artykul', { headers: { cookie: preview } })
const html = await expired.text()
assert.match(html, /Presentation session expired/)
assert.doesNotMatch(html, /draft slot/)
console.log('share password, limit and revocation passed')
