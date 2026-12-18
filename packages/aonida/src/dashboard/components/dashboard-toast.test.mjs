import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, test, vi } from 'vite-plus/test'
import { OperationError } from 'aonida/errors'
import { message } from '../i18n/errors.js'
import { useDashboardToast } from './dashboard-toast.js'

const notices = []
const record =
  (kind) =>
  (title, options = {}) => {
    notices.push({ kind, title, ...options })
    return options.id
  }
vi.mock('sonner', () => ({
  toast: Object.fromEntries(
    ['loading', 'dismiss', 'info', 'error', 'success', 'warning'].map((kind) => [
      kind,
      (...args) => record(kind)(...args),
    ]),
  ),
}))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key) => key, i18n: { getFixedT: () => (key) => key } }),
}))
afterEach(() => {
  notices.length = 0
})
function actions() {
  let api
  function Consumer() {
    api = useDashboardToast()
    return null
  }
  renderToStaticMarkup(createElement(Consumer))
  return api
}
function undo(run, options = {}) {
  const id = actions().success(message('trash.moved'), {
    contextAction: {
      label: message('common.actions.undo'),
      run,
      success: message('trash.restored'),
    },
    ...options,
  })
  const notice = notices.at(-1)
  expect(notice.id).toBe(id)
  return notice
}

test('repeated undo attempts share one pending operation and cannot replay a completed restoration', async () => {
  const gate = Promise.withResolvers()
  const restore = vi.fn(() => gate.promise)
  const notice = undo(restore)
  notice.action.props.run()
  const pending = notices.at(-1)
  expect(pending).toMatchObject({
    kind: 'loading',
    duration: Infinity,
    dismissible: false,
    id: notice.id,
  })
  expect(pending.title).toBe('common.status.runningNotificationAction')
  const busy = renderToStaticMarkup(pending.action)
  expect(busy).toContain('aria-busy="true"')
  expect(busy).toContain('aria-disabled="true"')
  expect(renderToStaticMarkup(notice.action)).not.toContain('aria-disabled="true"')
  pending.action.props.run()
  notice.action.props.run()
  expect(restore).toHaveBeenCalledTimes(1)
  gate.resolve()
  await gate.promise
  expect(notices.at(-1)).toMatchObject({
    kind: 'success',
    title: 'trash.restored',
    id: notice.id,
    action: null,
  })
  notice.action.props.run()
  expect(restore).toHaveBeenCalledTimes(1)
})

test('cancelling confirmation restores the focused action until focus leaves and permits a deliberate retry', async () => {
  const run = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  const notice = undo(run, { duration: 15000 })
  const { focusChanged } = notice.action.props
  focusChanged(true)
  expect(notices.at(-1).duration).toBe(Infinity)
  notice.action.props.run()
  await Promise.resolve()
  expect(notices.at(-1)).toMatchObject({ duration: Infinity, id: notice.id, dismissible: true })
  focusChanged(false)
  expect(notices.at(-1).duration).toBe(15000)
  notices.at(-1).action.props.run()
  await Promise.resolve()
  expect(run).toHaveBeenCalledTimes(2)
  expect(notices.at(-1).title).toBe('trash.restored')
})

for (const close of ['onDismiss', 'onAutoClose']) {
  test(close + ' invalidates stale keyboard and pointer callbacks', () => {
    const run = vi.fn()
    const closed = vi.fn()
    const notice = undo(run, { duration: 200, [close]: closed })
    expect(notice.duration).toBe(10000)
    notice[close](notice)
    notice.action.props.focusChanged(true)
    notice.action.props.run()
    expect(closed).toHaveBeenCalledWith(notice)
    expect(run).not.toHaveBeenCalled()
    expect(notices).toHaveLength(1)
  })
}

test.each([
  ['committed', 'errors.committed'],
  ['unknown', 'errors.unknownOutcome'],
])('a %s write outcome is never presented as safe to repeat', async (outcome, title) => {
  const run = vi.fn(async () => {
    throw new OperationError('OPERATION_FAILED', 'private detail', { outcome })
  })
  const notice = undo(run)
  notice.action.props.run()
  await Promise.resolve()
  const result = notices.at(-1)
  expect(result).toMatchObject({
    kind: 'error',
    title,
    id: notice.id,
    action: null,
    dismissible: true,
  })
  notice.action.props.run()
  expect(run).toHaveBeenCalledTimes(1)
})

test('completion of a navigation action dismisses only its own notification', async () => {
  const api = actions()
  const id = api.info(message('trash.restored'), {
    contextAction: { label: message('common.actions.openDocument'), run: () => true },
  })
  const open = notices.at(-1).action.props.run
  const other = undo(vi.fn())
  open()
  await Promise.resolve()
  expect(id).not.toEqual(other.id)
  expect(notices.at(-1)).toMatchObject({ kind: 'dismiss', title: id })
})
