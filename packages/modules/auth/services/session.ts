import { OperationError } from 'aonida/errors'
import type { Credentials, InvitationInput } from '../contracts/session.js'
import type { AuthContext } from '../contracts/context.js'
import { deliverInvitation } from './invite-user.js'

async function post(context: AuthContext, path: string, body: object, code?: string) {
  context.assertWritable()
  const incoming = context.request()
  const headers = incoming ? new Headers(incoming.headers) : new Headers({ origin: context.origin })
  headers.delete('content-length')
  if (code !== undefined) headers.set('x-aonida-login-code', code)
  headers.set('content-type', 'application/json')
  return context.authentication.handle(new Request(new URL('/api/auth/' + path, context.origin), {
    method: 'POST', headers, body: JSON.stringify(body),
  }), undefined)
}

export const {
  current, permissions, getUser, getSession, authenticate, status, login, logout, loginWithCode,
  sendLoginCode, requestPasswordReset, resetPassword, inviteUser,
} = {
  current() { return this.actor() },
  permissions() {
    const actor = this.actor()
    return actor?.type === 'user' ? actor.permissions : undefined
  },
  getUser() { return this.profile() },
  async getSession() {
    const actor = this.actor()
    const id = this.authentication.sessionId(actor)
    if (!id) return
    const verified = await this.authentication.currentActor(actor)
    if (verified?.type === 'user') return { id, userId: verified.id }
  },
  async authenticate(request: Request, provider?: string) {
    if (provider !== undefined) return this.authentication.external(request, provider)
    const result = await this.authentication.actor(request)
    return result.status === 'forbidden' && !request.headers.has('x-api-key')
      ? this.authentication.roleActor(request) : result
  },
  status() { return this.authentication.status() },
  login({ email, password, code }: Credentials) {
    return post(this, 'sign-in/email', { email, password }, code)
  },
  logout() { return post(this, 'sign-out', {}) },
  loginWithCode({ email, otp }: { email: string; otp: string }) {
    return post(this, 'sign-in/email-otp', { email, otp })
  },
  sendLoginCode(email: string) {
    return post(this, 'email-otp/send-verification-otp', {
      email, type: this.authentication.requireEmailCode ? 'email-verification' : 'sign-in',
    })
  },
  requestPasswordReset(email: string) { return post(this, 'request-password-reset', { email }) },
  resetPassword({ token, newPassword }: { token: string; newPassword: string }) {
    return post(this, 'reset-password', { token, newPassword })
  },
  async inviteUser(input: InvitationInput) {
    this.assertWritable()
    const actor = await this.authentication.currentActor(this.actor())
    if (this.readOnly || actor?.type !== 'user' || !actor.superAdmin)
      throw new OperationError('RECORD_ACCESS_DENIED', 'Invitations require a current administrator.')
    return deliverInvitation(this.access, this.authentication, actor.id.replace(/^user:/, ''), input)
  },
} satisfies ThisType<AuthContext>
