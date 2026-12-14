import { toast } from 'sonner'
import { createElement, useEffect, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import type { i18n } from 'i18next'
import { message, messageText } from '../i18n/errors.js'
import type { DashboardMessage } from '../i18n/errors.js'

export interface ToastContextAction {
  readonly label: DashboardMessage
  run(): void | boolean | Promise<void | boolean>
  readonly success?: DashboardMessage
  readonly error?: DashboardMessage
}

type LocalizedToastOptions = Omit<NonNullable<Parameters<typeof toast.info>[1]>, 'position' | 'description'> & {
  position?: NonNullable<Parameters<typeof toast.info>[1]>['position']
  description?: DashboardMessage
  contextAction?: ToastContextAction
}

function ToastDescription({ instance, value }: { instance: i18n; value: DashboardMessage }) {
  const { t } = useTranslation('dashboard', { i18n: instance })
  return messageText(t, value)
}

const actionDuration = 10_000

function ToastActionButton({ instance, action, run, focusChanged, pending }: {
  instance: i18n
  action: ToastContextAction
  run(): void
  focusChanged(focused: boolean): void
  pending: boolean
}) {
  const { t } = useTranslation('dashboard', { i18n: instance })
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const item = button.current?.closest<HTMLElement>('[data-sonner-toast]')
    if (!item) return
    const focus = (event: FocusEvent) => {
      if (!(event.relatedTarget instanceof Node) || !item.contains(event.relatedTarget)) focusChanged(true)
    }
    const blur = (event: FocusEvent) => {
      if (!(event.relatedTarget instanceof Node) || !item.contains(event.relatedTarget)) focusChanged(false)
    }
    item.addEventListener('focusin', focus)
    item.addEventListener('focusout', blur)
    return () => {
      item.removeEventListener('focusin', focus)
      item.removeEventListener('focusout', blur)
    }
  }, [focusChanged])
  return createElement('button', {
    type: 'button', ref: button, 'data-button': true, 'data-action': true,
    'aria-disabled': pending || undefined, 'aria-busy': pending || undefined, onClick: run,
  }, messageText(t, action.label))
}

export function useDashboardToast() {
  const { i18n } = useTranslation('dashboard')
  return useMemo(() => {
    function notify(kind: 'error' | 'info' | 'success' | 'warning', value: DashboardMessage | Error, options: LocalizedToastOptions = {}) {
      const t = i18n.getFixedT(null, 'dashboard')
      const { description, contextAction, position, ...rest } = options
      const title = messageText(t, value)
      const content = {
        ...rest, position: position ?? 'bottom-right',
        ...(description ? { description: createElement(ToastDescription, { instance: i18n, value: description }) } : {}),
      }
      if (!contextAction) return toast[kind](title, content)

      const id = rest.id ?? crypto.randomUUID()
      const duration = Math.max(rest.duration ?? 0, actionDuration)
      let status: 'ready' | 'running' | 'complete' = 'ready'
      let focused = false
      const show = (nextDuration: number) => toast[kind](title, {
        ...content, id, duration: nextDuration, dismissible: rest.dismissible ?? true,
        closeButton: rest.closeButton ?? true, action: actionButton(false), cancel: null,
        onDismiss: current => { status = 'complete'; rest.onDismiss?.(current) },
        onAutoClose: current => { status = 'complete'; rest.onAutoClose?.(current) },
      })
      const focusChanged = (hasFocus: boolean) => {
        focused = hasFocus
        if (status === 'ready') show(focused ? Infinity : duration)
      }
      const run = async () => {
        if (status !== 'ready') return
        status = 'running'
        toast.loading(messageText(t, message('common.status.runningNotificationAction')), {
          id, duration: Infinity, action: actionButton(true), cancel: null, description: null, dismissible: false,
        })
        try {
          if (await contextAction.run() === false) {
            status = 'ready'
            show(focused ? Infinity : duration)
            return
          }
          status = 'complete'
          if (contextAction.success) toast.success(messageText(t, contextAction.success), resultOptions)
          else toast.dismiss(id)
        } catch (error) {
          status = 'complete'
          toast.error(messageText(t, contextAction.error ?? error), resultOptions)
        }
      }
      const resultOptions = { id, duration: 4000, action: null, description: null, dismissible: true }
      const invoke = () => void run()
      const actionButton = (pending: boolean) => createElement(ToastActionButton, { instance: i18n, action: contextAction, run: invoke, focusChanged, pending })
      return show(duration)
    }
    return {
      error: (value: DashboardMessage | Error, options?: LocalizedToastOptions) => notify('error', value, options),
      info: (value: DashboardMessage | Error, options?: LocalizedToastOptions) => notify('info', value, options),
      success: (value: DashboardMessage | Error, options?: LocalizedToastOptions) => notify('success', value, options),
      warning: (value: DashboardMessage | Error, options?: LocalizedToastOptions) => notify('warning', value, options),
    }
  }, [i18n])
}
