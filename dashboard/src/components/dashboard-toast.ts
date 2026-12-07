import { toast } from '@medusajs/ui'
import { createElement, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { i18n } from 'i18next'
import { messageText } from '../i18n/errors.js'
import type { DashboardMessage } from '../i18n/errors.js'

type LocalizedToastOptions = Omit<NonNullable<Parameters<typeof toast.info>[1]>, 'position' | 'description'> & {
  description?: DashboardMessage
}

function ToastDescription({ instance, value }: { instance: i18n; value: DashboardMessage }) {
  const { t } = useTranslation('dashboard', { i18n: instance })
  return messageText(t, value)
}

export function useDashboardToast() {
  const { i18n } = useTranslation('dashboard')
  return useMemo(() => {
    function notify(kind: 'error' | 'info' | 'success' | 'warning', value: DashboardMessage | Error, options: LocalizedToastOptions = {}) {
      const t = i18n.getFixedT(null, 'dashboard')
      const { description, ...rest } = options
      return toast[kind](messageText(t, value), {
        ...rest, position: 'bottom-right', ...(description ? { description: createElement(ToastDescription, { instance: i18n, value: description }) } : {}),
      })
    }
    return {
      error: (value: DashboardMessage | Error, options?: LocalizedToastOptions) => notify('error', value, options),
      info: (value: DashboardMessage | Error, options?: LocalizedToastOptions) => notify('info', value, options),
      success: (value: DashboardMessage | Error, options?: LocalizedToastOptions) => notify('success', value, options),
      warning: (value: DashboardMessage | Error, options?: LocalizedToastOptions) => notify('warning', value, options),
    }
  }, [i18n])
}
