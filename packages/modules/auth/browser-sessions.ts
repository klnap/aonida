import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import type { AuthenticationOptions } from './authentication.js'
import type { createPasswordCodec } from './password.js'

import { authorizationURL, type SignInMethod } from './interactive-sign-in.js'

interface SessionOptions {
  methods: ReadonlyMap<string, SignInMethod>
  options: AuthenticationOptions
  pool: Pool
  secret: string
  lifetime: number
  password: ReturnType<typeof createPasswordCodec>
  blocked: (password: string) => Promise<boolean>
  resume: ((query: string) => Promise<string | undefined>) | undefined
  minLength: number
}

interface Account {
  id: string
  email: string
  name: string
  emailVerified: boolean
  password: string | null
  status: string
}
interface Session {
  firstName: string | null
  lastName: string | null
  id: string
  userId: string
  name: string
  email: string
  status: string
  granted: boolean
  createdAt: Date
  expiresAt: Date
}

const random = () => randomBytes(32).toString('base64url')
const valid = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
const failure = (status = 401, code = 'INVALID_CREDENTIALS') => json({ code }, status)
const ok = () => json({ status: true })

function cookie(headers: Headers, name: string) {
  const values = headers.get('cookie')?.split(';').map(pair => pair.trim()).filter(pair => pair.startsWith(name + '='))
  return values?.length === 1 ? values[0]!.slice(name.length + 1) : undefined
}

async function bodyOf(request: Request): Promise<Record<string, unknown> | undefined> {
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return
  const reader = request.body?.getReader()
  if (!reader) return
  const buffer = new Uint8Array(16384)
  let length = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value.length > buffer.length - length) {
        await reader.cancel()
        return
      }
      buffer.set(value, length)
      length += value.length
    }
    const body: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length)))
    if (body && typeof body === 'object' && !Array.isArray(body)) return body as Record<string, unknown>
  } catch { return }
  finally { reader.releaseLock() }
}

export function browserSessions({ options, methods, pool, secret, lifetime, password, blocked, minLength, resume }: SessionOptions) {
  const prefix = options.production ? '__Host-tbd.' : 'tbd.'
  const sessionName = prefix + 'session_token'
  const challengeName = prefix + 'login_challenge'
  const origin = new URL(options.baseURL).origin
  const trustedOrigins = new Set(options.trustedOrigins)
  const digest = (purpose: string, value: string) => createHmac('sha256', secret).update(purpose).update('\0').update(value).digest('base64url')
  const sessionDigest = (value: string) => 'v3_' + digest('browser-session', value)
  const credential = (headers: Headers) => {
    const value = cookie(headers, sessionName)
    return valid(value) ? sessionDigest(value) : undefined
  }
  function issue(response: Response, name: string, value: string, seconds: number) {
    response.headers.append('set-cookie', `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(seconds)}${options.production ? '; Secure' : ''}`)
    return response
  }
  async function transaction<T>(work: (client: PoolClient) => Promise<T>) {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const result = await work(client)
      await client.query('COMMIT')
      return result
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally { client.release() }
  }

  const live = `s.token = $1 AND s."updatedAt" BETWEEN s."createdAt" AND clock_timestamp()
    AND s."expiresAt" > clock_timestamp() AND s."updatedAt" + interval '1 hour' > clock_timestamp()
    AND s."createdAt" + $2 * interval '1 second' > clock_timestamp()`
  async function read(headers: Headers, activity = false, client: Pool | PoolClient = pool, lock = false) {
    const token = credential(headers)
    if (!token) return
    const values = [token, lifetime]
    // A concurrent refresh must recheck the live row after waiting. Only real, explicitly
    // reported interaction can renew it. Skip touches in the first ten seconds of a window.
    if (activity) await client.query(`UPDATE public.session s SET "updatedAt" = clock_timestamp(),
      "expiresAt" = least(s."createdAt" + $2 * interval '1 second', clock_timestamp() + interval '1 hour')
      FROM public.cms_users c WHERE c.user_id = s."userId" AND c.status = 'active' AND ${live}
        AND s."expiresAt" <= clock_timestamp() + interval '3590 seconds'
        AND s."expiresAt" < s."createdAt" + $2 * interval '1 second'`, values)
    const result = await client.query<Session>(`SELECT s.id, s."userId", s."createdAt", s."expiresAt", u.email, u.name, c.status, c.first_name AS "firstName", c.last_name AS "lastName",
      EXISTS (SELECT 1 FROM public.cms_administrators a WHERE a.user_id = u.id) AS granted
      FROM public.session s JOIN public."user" u ON u.id = s."userId"
      JOIN public.cms_users c ON c.user_id = u.id WHERE ${live} ${lock ? 'FOR UPDATE OF s' : ''}`, values)
    const row = result.rows[0]
    return row && { ...row, createdAt: new Date(row.createdAt), expiresAt: new Date(row.expiresAt) }
  }

  async function account(email: string, client: Pool | PoolClient = pool, lock = false) {
    // A statement can take its snapshot before waiting for a password writer.
    // Lock the owner first so the credential read uses a fresh READ COMMITTED snapshot.
    if (lock) await client.query('SELECT id FROM public."user" WHERE email = $1 FOR UPDATE', [email])
    const result = await client.query<Account>(`SELECT u.id, u.email, u.name, u."emailVerified", c.status,
      (SELECT password FROM public.account WHERE "userId" = u.id AND "providerId" = 'credential') AS password
      FROM public."user" u JOIN public.cms_users c ON c.user_id = u.id WHERE u.email = $1
      ${lock ? 'FOR UPDATE OF u, c' : ''}`, [email])
    return result.rows[0]
  }

  async function create(client: PoolClient, user: Account, headers: Headers, address?: string, prior?: Session, url?: string) {
    // Bound retirement on admission. The owner lock is held, and busy rows are
    // left for later. Validation always checks the deadlines independently.
    await client.query(`DELETE FROM public.session WHERE id IN (
      SELECT id FROM public.session WHERE "userId" = $1 AND ("expiresAt" <= clock_timestamp()
        OR "createdAt" + $2 * interval '1 second' <= clock_timestamp()
        OR "updatedAt" + interval '1 hour' <= clock_timestamp())
      ORDER BY "expiresAt", id LIMIT 32 FOR UPDATE SKIP LOCKED)`, [user.id, lifetime])
    const token = random()
    const id = random()
    const result = await client.query(`INSERT INTO public.session (id, "userId", token, "createdAt", "updatedAt", "expiresAt", "ipAddress", "userAgent")
      SELECT $1,$2,$3,started,t,least(t + interval '1 hour', started + $4 * interval '1 second'),$5,$6
      FROM (SELECT t, coalesce($7::timestamptz, t) AS started FROM (SELECT clock_timestamp() AS t) instant) times
      WHERE started + $4 * interval '1 second' > t`,
    [id, user.id, sessionDigest(token), lifetime, address ?? null, headers.get('user-agent')?.slice(0, 512) ?? null, prior?.createdAt ?? null])
    if (result.rowCount !== 1) throw new Error('Session admission expired.')
    // The Dashboard token property is a management handle, never a browser credential.
    return issue(json({ ...(url ? { redirect: true, url } : {}), token: id, user: { id: user.id, name: user.name, email: user.email } }), sessionName, token, lifetime)
  }

  async function limit(path: string, address: string, identifier: string) {
    const recovery = path === '/request-password-reset'
    const seconds = recovery || path === '/reset-password' ? 300 : 60
    const maximum = recovery || path === '/email-otp/send-verification-otp' ? 3 : 5
    const buckets = [[digest('network:' + path, address), maximum], [digest('principal:' + path, identifier || address), maximum]] as const
    for (const [key, ceiling] of buckets) {
      const result = await pool.query(`INSERT INTO public.rate_limit AS r (id, key, count, "lastRequest")
        VALUES ($1,$2,1,floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint)
        ON CONFLICT (key) DO UPDATE SET count = CASE WHEN r."lastRequest" <= excluded."lastRequest" - $3 THEN 1 ELSE r.count+1 END,
          "lastRequest" = CASE WHEN r."lastRequest" <= excluded."lastRequest" - $3 THEN excluded."lastRequest" ELSE r."lastRequest" END
        WHERE r.count < $4 OR r."lastRequest" <= excluded."lastRequest" - $3 RETURNING count`,
      [random(), 'browser:' + key, seconds * 1000, ceiling])
      if (!result.rowCount) return false
    }
    if (randomInt(16) === 0) {
      await pool.query(`WITH expired AS (
        SELECT id FROM public.rate_limit WHERE key LIKE 'browser:%'
          AND "lastRequest" < extract(epoch FROM clock_timestamp()) * 1000 - 300000
          LIMIT 128 FOR UPDATE SKIP LOCKED
      ), retired AS (DELETE FROM public.rate_limit WHERE id IN (SELECT id FROM expired))
      DELETE FROM public.verification WHERE id IN (
        SELECT id FROM public.verification WHERE "expiresAt" <= clock_timestamp()
        AND (identifier LIKE 'mailbox:%' OR identifier LIKE 'recovery:%' OR identifier LIKE 'interactive:%') LIMIT 64 FOR UPDATE SKIP LOCKED)`)
    }
    return true
  }

  const requireEmailCode = options.requireEmailCode === true
  const purpose = requireEmailCode ? 'email-verification' : 'sign-in'
  const challengeId = (userId: string, reset: boolean) => (reset ? 'recovery:' : 'mailbox:') + userId
  async function retire(client: PoolClient, user: Account) {
    await client.query(`DELETE FROM public.verification WHERE identifier IN ($1,$2,$3,$4)
      OR (identifier LIKE 'reset-password:%' AND value = $5)`,
    [challengeId(user.id, true), challengeId(user.id, false), 'sign-in-otp-' + user.email, 'email-verification-otp-' + user.email, user.id])
    await client.query('DELETE FROM public.session WHERE "userId" = $1', [user.id])
  }

  async function send(email: string, reset: boolean) {
    const binding = random()
    const otp = randomInt(100_000_000).toString().padStart(8, '0')
    const response = reset ? ok() : issue(ok(), challengeName, binding, 300)
    const id = random()
    const proof = reset ? digest('reset', binding) : digest(purpose, binding + otp)
    const user = await transaction(async client => {
      const current = await account(email, client, true)
      if (current?.status !== 'active') return
      const identifier = challengeId(current.id, reset)
      await client.query('DELETE FROM public.verification WHERE identifier = $1', [identifier])
      const issued = await client.query<{ expiresAt: Date }>(`INSERT INTO public.verification (id, identifier, value, "expiresAt")
        VALUES ($1,$2,$3,clock_timestamp() + $4 * interval '1 second') RETURNING "expiresAt"`, [id, identifier, '0:' + proof, reset ? 3600 : 300])
      return { ...current, expiresAt: issued.rows[0]!.expiresAt.toISOString() }
    })
    if (!user) return response
    try {
      const result = reset
        ? await options.email!.sendTemplate({ kind: user.password ? 'password-recovery' : 'set-password', to: user.email,
          data: { name: user.name, expiresAt: user.expiresAt, url: origin + (options.dashboardPath ?? '/dashboard') + '/reset-password#token=' + id + binding } })
        : await options.email!.sendTemplate({ kind: 'email-otp', to: user.email, data: { otp, expiresInMinutes: 5, expiresAt: user.expiresAt } })
      if (!result.accepted) throw new Error('Rejected delivery.')
    } catch {
      options.logger({ level: 'error', component: 'authentication', event: reset ? 'recovery-email.failed' : 'otp-email.failed',
        code: reset ? 'RECOVERY_EMAIL_FAILED' : 'OTP_EMAIL_FAILED' })
      await pool.query('DELETE FROM public.verification WHERE id = $1', [id])
    }
    return response
  }

  async function consumeCode(client: PoolClient, user: Account, binding: string, code: string) {
    const result = await client.query<{ id: string; value: string }>(`SELECT id, value FROM public.verification
      WHERE identifier = $1 AND "expiresAt" > clock_timestamp() FOR UPDATE`, [challengeId(user.id, false)])
    const row = result.rows[0]
    if (!row || result.rowCount !== 1 || !/^[012]:[A-Za-z0-9_-]{43}$/.test(row.value)) return false
    const accepted = timingSafeEqual(Buffer.from(row.value.slice(2)), Buffer.from(digest(purpose, binding + code)))
    if (accepted || row.value.startsWith('2:')) {
      const removed = await client.query('DELETE FROM public.verification WHERE id = $1 AND "expiresAt" > clock_timestamp()', [row.id])
      return accepted && removed.rowCount === 1
    }
    await client.query('UPDATE public.verification SET value = $2 WHERE id = $1', [row.id, (Number(row.value[0]) + 1) + row.value.slice(1)])
    return false
  }

  async function replace(client: PoolClient, user: Account, hash: string) {
    const updated = await client.query(`UPDATE public.account SET password = $2, "updatedAt" = clock_timestamp()
      WHERE "userId" = $1 AND "providerId" = 'credential'`, [user.id, hash])
    if (updated.rowCount === 0) {
      await client.query(`INSERT INTO public.account (id, "userId", "accountId", "providerId", password, "updatedAt")
        VALUES ($1, $2, $2, 'credential', $3, clock_timestamp())`, [random(), user.id, hash])
    } else if (updated.rowCount !== 1) throw new Error('Ambiguous recovery account.')
    await retire(client, user)
  }

  async function recover(token: string, next: string) {
    if (!/^[\w-]{86}$/.test(token)) return failure(400, 'INVALID_TOKEN')
    const id = token.slice(0, 43)
    const proof = '0:' + digest('reset', token.slice(43))
    const { rows } = await pool.query<{ email: string; id: string }>(`SELECT u.email, u.id FROM public.verification v
      JOIN public."user" u ON v.identifier = 'recovery:' || u.id WHERE v.id = $1 AND v.value = $2 AND v."expiresAt" > clock_timestamp()`, [id, proof])
    const target = rows[0]
    if (!target) return failure(400, 'INVALID_TOKEN')
    const hash = await password.hash(next)
    return transaction(async client => {
      const user = await account(target.email, client, true)
      if (user?.id !== target.id || user.status !== 'active') return failure(400, 'INVALID_TOKEN')
      const used = await client.query(`DELETE FROM public.verification WHERE id = $1 AND value = $2
        AND identifier = $3 AND "expiresAt" > clock_timestamp()`, [id, proof, challengeId(user.id, true)])
      if (!used.rowCount) return failure(400, 'INVALID_TOKEN')
      await replace(client, user, hash)
      return ok()
    })
  }

  async function login(headers: Headers, email: string, input: Record<string, unknown>, otpOnly: boolean, address?: string) {
    const url = resume && typeof input.oauth_query === 'string' ? await resume(input.oauth_query) : undefined
    if (resume && input.oauth_query && !url) return failure(400, 'INVALID_REQUEST')
    const binding = cookie(headers, challengeName)
    const code = otpOnly ? input.otp : headers.get('x-aonida-login-code')
    const combined = requireEmailCode || otpOnly
    if (combined && (!valid(binding) || typeof code !== 'string' || !/^\d{8}$/.test(code))) return failure()
    const initial = await account(email)
    if (!otpOnly) {
      if (typeof input.password !== 'string' || !input.password || input.password.length > 128) return failure()
      if (!await password.verify({ hash: initial?.password ?? '', password: input.password })) return failure()
    }
    if (initial?.status !== 'active') return failure()
    return transaction(async client => {
      const user = await account(email, client, true)
      if (user?.id !== initial.id || user.status !== 'active') return failure()
      if (user.password !== initial.password) return otpOnly ? failure(400, 'INVALID_OTP') : failure()
      if (combined && !await consumeCode(client, user, binding!, code as string)) return failure(400, 'INVALID_OTP')
      if (otpOnly && !user.emailVerified) {
        await retire(client, user)
        await client.query(`DELETE FROM public.account WHERE "userId" = $1 AND "providerId" = 'credential'`, [user.id])
        await client.query('UPDATE public."user" SET "emailVerified" = true, "updatedAt" = clock_timestamp() WHERE id = $1', [user.id])
      }
      return create(client, user, headers, address, undefined, url)
    })
  }

  const flowCookie = prefix + 'interactive'
  const callback = origin + (options.apiPath ?? '/api') + '/auth/sign-in/interactive/callback'
  const dashboard = origin + (options.dashboardPath ?? '/dashboard') + '/'
  const flowKey = (state: string, binding: string) => digest('interactive', callback + '\0' + state + '\0' + binding)

  async function begin(headers: Headers, input: Record<string, unknown>, email: string) {
    const method = typeof input.method === 'string' && methods.get(input.method)
    if (!method) return failure(400, 'INVALID_REQUEST')
    const state = random()
    const binding = random()
    const id = flowKey(state, binding)
    return transaction(async client => {
      let factor = ''
      if (requireEmailCode) {
        const challenge = cookie(headers, challengeName)
        if (!valid(challenge) || typeof input.otp !== 'string' || !/^\d{8}$/.test(input.otp)) return failure()
        const user = await account(email, client, true)
        if (user?.status !== 'active' || !await consumeCode(client, user, challenge, input.otp)) return failure()
        factor = digest('interactive-factor', JSON.stringify([user.id, user.email]))
      }
      await client.query(`INSERT INTO public.verification (id, identifier, value, "expiresAt")
        VALUES ($1, $2, $3, clock_timestamp() + interval '5 minutes')`, [id, 'interactive:' + method.id, factor])
      return issue(json({ url: authorizationURL(method, callback, state, digest('pkce', id)) }), flowCookie, binding, 300)
    })
  }

  async function complete(request: Request, address?: string) {
    const query = new URL(request.url).searchParams
    const state = query.get('state')
    const code = query.get('code')
    const binding = cookie(request.headers, flowCookie)
    if (!valid(binding) || !valid(state) || query.getAll('state').length !== 1) return failure()
    const id = flowKey(state, binding)
    // Commit consumption before contacting the adapter. An uncertain exchange must never be replayed.
    const { rows } = await pool.query<{ identifier: string; value: string; expires: Date }>(
      `DELETE FROM public.verification WHERE id = $1 AND identifier LIKE 'interactive:%'
        AND "expiresAt" > clock_timestamp() RETURNING identifier, value, "expiresAt" AS expires`, [id])
    const flow = rows[0]
    const method = flow && methods.get(flow.identifier.slice('interactive:'.length))
    if (!method || query.has('error') || !code || code.length > 4096 || query.getAll('code').length !== 1 ||
        ((methods.size > 1 || query.has('iss')) && (query.getAll('iss').length !== 1 || query.get('iss') !== method.issuer))) return failure()
    let userId: string | undefined
    try {
      const proof = await method.exchange({ code, redirectURI: callback, codeVerifier: digest('pkce', id) })
      if (proof?.issuer !== method.issuer || typeof proof.subject !== 'string' || !proof.subject.trim()) return failure()
      userId = await method.linkedUserId(proof.subject)
    } catch { return failure() }
    if (typeof userId !== 'string' || !userId || userId.includes('\0')) return failure()
    return transaction(async client => {
      const { rows } = await client.query<Account>(`SELECT u.id, u.email, u.name, u."emailVerified", c.status, NULL AS password
        FROM public."user" u JOIN public.cms_users c ON c.user_id = u.id
        WHERE u.id = $1 AND clock_timestamp() < $2::timestamptz FOR UPDATE OF u, c`, [userId, flow.expires])
      const user = rows[0]
      if (user?.status !== 'active' || (requireEmailCode &&
          flow.value !== digest('interactive-factor', JSON.stringify([user.id, user.email])))) return failure()
      const session = await create(client, user, request.headers, address)
      if (!session.ok) return session
      session.headers.set('location', dashboard)
      session.headers.set('referrer-policy', 'no-referrer')
      return issue(new Response(null, { status: 303, headers: session.headers }), flowCookie, '', 0)
    })
  }

  async function handle(request: Request, path: string, address?: string) {
    const headers = request.headers
    const site = headers.get('sec-fetch-site')
    const source = headers.get('origin')
    if (source && source !== origin && !trustedOrigins.has(source)) return failure(403, 'ORIGIN_REJECTED')
    if (path === '/sign-in/interactive/callback') return complete(request, address)
    if (request.method === 'GET') {
      const session = await read(headers, path === '/get-session' && site === 'same-origin' && headers.get('x-aonida-activity') === '1')
      if (!session || session.status !== 'active') return path === '/get-session' ? json(null) : failure()
      if (path === '/get-session') {
        return json({ session: { id: session.id, token: session.id, userId: session.userId, createdAt: session.createdAt, expiresAt: session.expiresAt },
          user: { id: session.userId, name: session.name, email: session.email } })
      }
      const result = await pool.query(`SELECT id, id AS token, "createdAt", "expiresAt", "userAgent", "ipAddress" FROM public.session
        WHERE "userId" = $1 AND "expiresAt" > clock_timestamp() AND "updatedAt" BETWEEN "createdAt" AND clock_timestamp()
        AND "updatedAt" + interval '1 hour' > clock_timestamp()
        AND "createdAt" + $2 * interval '1 second' > clock_timestamp()
        ORDER BY (id = $3) DESC, "createdAt" DESC, id LIMIT 100`, [session.userId, lifetime, session.id])
      return json(result.rows.map(row => ({ ...row, createdAt: new Date(row.createdAt), expiresAt: new Date(row.expiresAt) })))
    }
    if (!source || (site && site !== 'same-origin' && site !== 'none' && !trustedOrigins.has(source))) return failure(403, 'ORIGIN_REJECTED')
    if (path === '/sign-out') {
      const token = credential(headers)
      if (token) await pool.query('DELETE FROM public.session WHERE token = $1', [token])
      return issue(ok(), sessionName, '', 0)
    }
    const input = await bodyOf(request)
    if (!input) return failure(400, 'INVALID_REQUEST')
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : ''
    const personal = path.startsWith('/revoke-') || path === '/change-password'
    const session = personal ? await read(headers) : undefined
    if (personal && session?.status !== 'active') return failure()
    const principal = personal ? session!.userId : path === '/reset-password' ? '' : email
    if (!await limit(path, address ?? 'unknown', principal)) return failure(429, 'RATE_LIMITED')
    if (path === '/sign-in/interactive') return begin(headers, input, email)
    if (path === '/change-password' || path === '/reset-password') {
      const next = input.newPassword
      if (typeof next !== 'string' || next.length < minLength || next.length > 128) return failure(400, 'INVALID_PASSWORD')
      if (await blocked(next)) return failure(400, 'PASSWORD_BLOCKED')
      if (path === '/reset-password') return recover(typeof input.token === 'string' ? input.token : '', next)
    }
    if (!personal) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return failure(400, 'INVALID_REQUEST')
      if (path === '/request-password-reset') return send(email, true)
      if (path === '/email-otp/send-verification-otp') return input.type === purpose ? send(email, false) : failure(400, 'INVALID_REQUEST')
      return login(headers, email, input, path === '/sign-in/email-otp', address)
    }
    if (!session) return failure()
    const current = input.currentPassword
    if (typeof current !== 'string' || !current || current.length > 128) return failure(403, 'PASSWORD_REQUIRED')
    const initial = await account(session.email)
    if (!initial || !await password.verify({ hash: initial.password ?? '', password: current })) return failure(400, 'INVALID_PASSWORD')
    const replacement = path === '/change-password' ? await password.hash(input.newPassword as string) : undefined
    return transaction(async client => {
      const user = await account(session.email, client, true)
      if (!user || user.id !== session.userId || initial.id !== user.id || user.status !== 'active' || user.password !== initial.password) return failure()
      const liveSession = await read(headers, false, client, true)
      if (!liveSession || liveSession.id !== session.id || liveSession.userId !== user.id) return failure()
      if (replacement) {
        await replace(client, user, replacement)
        return create(client, user, headers, address, liveSession)
      }
      if (path === '/revoke-session') {
        if (!valid(input.token)) return failure(400, 'INVALID_REQUEST')
        await client.query('DELETE FROM public.session WHERE "userId" = $1 AND id = $2', [user.id, input.token])
      } else if (path === '/revoke-other-sessions') {
        await client.query('DELETE FROM public.session WHERE "userId" = $1 AND id <> $2', [user.id, session.id])
      } else if (path === '/revoke-sessions') {
        await client.query('DELETE FROM public.session WHERE "userId" = $1', [user.id])
      } else return failure(404, 'NOT_FOUND')
      return path === '/revoke-sessions' || input.token === session.id ? issue(ok(), sessionName, '', 0) : ok()
    })
  }
  return {
    read,
    async providerSession(headers: Headers) {
      const snapshot = new Headers(headers)
      const row = await read(snapshot)
      return row?.status === 'active' ? credential(snapshot) : undefined
    },
    async handle(request: Request, path: string, address?: string) {
      try { return await handle(request, path, address) }
      catch {
        options.logger({ level: 'error', component: 'authentication', event: 'browser.failed', code: 'AUTH_UNAVAILABLE' })
        return failure(503, 'AUTHENTICATION_UNAVAILABLE')
      }
    },
  }
}
