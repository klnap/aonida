// @vitest-environment jsdom
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vite-plus/test'
import { DashboardClientContext, bootstrapKey } from 'aonida/dashboard/api/dashboard-queries.js'
import { AuthenticationFlow } from './authentication-screens.js'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key) => key, i18n: { language: 'en' } }),
}))
let root
afterEach(async () => {
  await act(async () => root?.unmount())
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})
const password = 'Example for testing'
const email = 'reader@example.test'
async function open(client, path = '/admin/', state = {}, options = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  history.replaceState(null, '', path)
  const query = new QueryClient()
  const refresh = vi.spyOn(query, 'invalidateQueries')
  root = createRoot(document.body.appendChild(document.createElement('div')))
  const required = {
    state: {
      status: 'signed-out',
      emailOtp: false,
      recovery: true,
      minPasswordLength: 10,
      ...state,
    },
    ...options,
  }
  const render = async () =>
    act(async () =>
      root.render(
        h(
          QueryClientProvider,
          { client: query },
          h(
            DashboardClientContext.Provider,
            { value: client },
            h(AuthenticationFlow, { required: { ...required } }),
          ),
        ),
      ),
    )
  await render()
  return { render, refresh }
}
const input = (selector, index = 0) => document.querySelectorAll(selector)[index]
const fill = async (selector, value, index) =>
  act(async () => {
    const field = input(selector, index)
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
const submit = () =>
  act(async () =>
    document
      .querySelector('form')
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  )
const click = (key) =>
  act(async () =>
    [...document.querySelectorAll('button')]
      .find((button) => button.textContent.includes(key))
      .click(),
  )
const secret = 'input[type=password]'

test('invitation stays usable after URL cleanup and a parent render, without submitting mismatched passwords', async () => {
  const token = 'a'.repeat(64)
  const acceptInvitation = vi.fn()
  const { render, refresh } = await open({ acceptInvitation }, '/admin/#invitation=' + token)
  expect(location.hash).toBe('')
  await fill('#invite-first-name', 'Test')
  await fill('#invite-last-name', 'Member')
  await render()
  expect(input('#invite-first-name')?.value).toBe('Test')
  await fill(secret, password)
  await fill(secret, 'Different value', 1)
  await submit()
  expect(acceptInvitation).not.toHaveBeenCalled()
  await fill(secret, password, 1)
  await submit()
  expect(acceptInvitation).toHaveBeenCalledWith({
    token,
    firstName: 'Test',
    lastName: 'Member',
    password,
  })
  expect(input('#invite-first-name')).toBeUndefined()
  expect(refresh).toHaveBeenCalledWith({ queryKey: bootstrapKey })
})

test('recovery strips the token before typing and preserves it only through the submitted reset', async () => {
  const resetPassword = vi.fn()
  const { render, refresh } = await open({ resetPassword }, '/admin/reset-password#token=one-time')
  expect(location.hash).toBe('')
  await render()
  await fill(secret, password)
  await fill(secret, 'Mismatch', 1)
  await submit()
  expect(resetPassword).not.toHaveBeenCalled()
  await fill(secret, password, 1)
  await submit()
  expect(resetPassword).toHaveBeenCalledWith('one-time', password)
  expect(input(secret)).toBeUndefined()
  await click('auth.signIn')
  expect(location.pathname).toBe('/admin/')
  expect(refresh).toHaveBeenCalledWith({ queryKey: bootstrapKey })
})

test('recovery request does not reveal delivery failures and permits a return to sign-in', async () => {
  const requestPasswordReset = vi.fn().mockRejectedValue(new Error('private cause'))
  await open({ requestPasswordReset })
  await click('auth.forgotPassword')
  await fill('#auth-forgot-email', email)
  await submit()
  expect(requestPasswordReset).toHaveBeenCalledWith(email)
  expect(document.body.textContent).not.toContain('private cause')
  expect(input('#auth-forgot-email')).toBeUndefined()
  await click('auth.backToSignIn')
  expect(input('#auth-email').value).toBe('')
})

test('sign-in retries preserve the signed resume query but do not refresh access after failure', async () => {
  const signIn = vi.fn().mockRejectedValueOnce(new Error('private cause')).mockResolvedValue({})
  const query = 'client_id=client&sig=example&state=a%2Bb'
  const { refresh } = await open({ signIn }, '/admin/?' + query)
  await fill('#auth-email', email)
  await fill(secret, password)
  await submit()
  expect(refresh).not.toHaveBeenCalled()
  expect(document.body.textContent).not.toContain('private cause')
  await submit()
  expect(signIn).toHaveBeenLastCalledWith(email, password, query, undefined)
  expect(input(secret).value).toBe('')
  expect(refresh).toHaveBeenCalledTimes(1)
})

test('forbidden users refresh the session even when sign-out cannot confirm delivery', async () => {
  const signOut = vi.fn().mockRejectedValue(new Error())
  const { refresh } = await open({ signOut }, '/admin/', { status: 'forbidden' })
  await click('auth.signOut')
  expect(signOut).toHaveBeenCalledTimes(1)
  expect(refresh).toHaveBeenCalledWith({ queryKey: bootstrapKey })
})

test('combined verification resends for the same identity and retains leading zeros', async () => {
  const signIn = vi.fn(),
    sendSignInCode = vi.fn()
  await open({ signIn, sendSignInCode }, '/admin/', { requireEmailCode: true })
  await fill('#auth-email', email)
  await fill(secret, password)
  await submit()
  expect(signIn).not.toHaveBeenCalled()
  expect(input('#auth-email').disabled).toBe(true)
  await click('auth.resendCode')
  expect(sendSignInCode.mock.calls).toEqual([
    [email, true],
    [email, true],
  ])
  await fill('#auth-code', '00 1234')
  await submit()
  expect(signIn).toHaveBeenCalledWith(email, password, undefined, '001234')
})

test('passwordless sign-in clears the previous password and uses the code endpoint', async () => {
  const signInWithCode = vi.fn(),
    sendSignInCode = vi.fn()
  await open({ signInWithCode, sendSignInCode }, '/admin/', { emailOtp: true })
  await fill('#auth-email', email)
  await fill(secret, password)
  await click('auth.useEmailCode')
  await click('auth.usePassword')
  expect(input(secret).value).toBe('')
  await click('auth.useEmailCode')
  await click('auth.sendCode')
  expect(sendSignInCode).toHaveBeenCalledWith(email, false)
  await fill('#auth-code', '000123')
  await submit()
  expect(signInWithCode).toHaveBeenCalledWith(email, '000123')
})

test.each([[true, false], [false, true], [false, false]])(
  'setup respects project initialization (%s) and email code policy (%s)',
  async (projectInitialized, requireEmailCode) => {
    const provisionAdministrator = vi.fn(),
      setupInstallation = vi.fn(),
      signIn = vi.fn().mockResolvedValue({})
    const { refresh } = await open(
      { provisionAdministrator, setupInstallation, signIn },
      '/admin/',
      { status: 'setup-required', requireEmailCode },
      { projectInitialized, setupAvailable: true },
    )
    if (!projectInitialized) await fill('#project-name', ' Example ')
    await fill('#setup-name', ' First User ')
    await fill('#setup-email', email)
    await fill(secret, password)
    await fill(secret, password, 1)
    await fill('#setup-token', 'operator-input')
    await submit()
    const administrator = { name: 'First User', email, password }
    if (projectInitialized) {
      expect(provisionAdministrator).toHaveBeenCalledWith(administrator, 'operator-input')
      expect(setupInstallation).not.toHaveBeenCalled()
    } else {
      expect(setupInstallation).toHaveBeenCalledWith(
        { administrator, projectName: 'Example', locale: expect.objectContaining({ code: 'en' }) },
        'operator-input',
      )
      expect(provisionAdministrator).not.toHaveBeenCalled()
    }
    expect(input('#setup-token')).toBeUndefined()
    expect(input(secret)).toBeUndefined()
    if (requireEmailCode) expect(signIn).not.toHaveBeenCalled()
    else expect(signIn).toHaveBeenCalledExactlyOnceWith(email, password)
    expect(refresh).toHaveBeenCalledWith({ queryKey: bootstrapKey })
    await click('common.actions.retry')
    expect(refresh).toHaveBeenCalledTimes(2)
    expect(provisionAdministrator.mock.calls.length + setupInstallation.mock.calls.length).toBe(1)
  },
)

test('setup shows validation and request errors and clears the submitted operator credential', async () => {
  let rejectProvisioning
  const provisionAdministrator = vi.fn(() => new Promise((_, reject) => {
    rejectProvisioning = reject
  }))
  const { refresh } = await open(
    { provisionAdministrator },
    '/admin/',
    { status: 'setup-required' },
    { projectInitialized: true, setupAvailable: true },
  )
  await fill('#setup-name', 'First User')
  await fill('#setup-email', email)
  await fill(secret, password)
  await fill(secret, 'Different value', 1)
  await fill('#setup-token', 'operator-input')
  await submit()
  expect(document.querySelector('[role=alert]').textContent).toBe('auth.passwordMismatch')
  expect(provisionAdministrator).not.toHaveBeenCalled()

  await fill(secret, password, 1)
  await submit()
  expect(document.querySelector('form').getAttribute('aria-busy')).toBe('true')
  expect(input('#setup-name').disabled).toBe(true)
  expect(input('#setup-token').value).toBe('')

  await act(async () => rejectProvisioning(new Error('Request failed')))
  expect(document.querySelector('form').getAttribute('aria-busy')).toBe('false')
  expect(document.querySelector('[role=alert]').textContent).toBe('setup.failed')
  expect(input('#setup-name').value).toBe('First User')
  expect(refresh).toHaveBeenCalledWith({ queryKey: bootstrapKey })
})
