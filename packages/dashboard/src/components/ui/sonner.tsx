import { icons as dashboardIcons } from '../icons.js'
import { Toaster as Sonner } from 'sonner'
import type { ToasterProps } from 'sonner'
import { useTranslation } from 'react-i18next'
import { Spinner } from './spinner.js'

export function Toaster({ theme = 'system' }: Pick<ToasterProps, 'theme'>) {
  const { t } = useTranslation('dashboard')
  return <Sonner
    className="aonida-toaster"
    position="bottom-right"
    theme={theme}
    gap={12}
    offset={24}
    closeButton
    containerAriaLabel={t('common.status.notifications')}
    toastOptions={{
      unstyled: true,
      closeButtonAriaLabel: t('common.actions.dismissNotification'),
      classNames: { toast: 'aonida-toast' },
    }}
    icons={{
      info: <dashboardIcons.status.info size={20} aria-hidden="true" />,
      success: <dashboardIcons.status.success size={20} aria-hidden="true" />,
      error: <dashboardIcons.status.error size={20} aria-hidden="true" />,
      warning: <dashboardIcons.status.warning size={20} aria-hidden="true" />,
      loading: <Spinner className="size-5" />,
      close: <dashboardIcons.control.close size={16} aria-hidden="true" />,
    }}
  />
}
