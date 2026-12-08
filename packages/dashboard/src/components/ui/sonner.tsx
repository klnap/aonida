import { Icon } from './icon.js'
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
      info: <Icon icon={dashboardIcons.status.info} size={20} />,
      success: <Icon icon={dashboardIcons.status.success} size={20} />,
      error: <Icon icon={dashboardIcons.status.error} size={20} />,
      warning: <Icon icon={dashboardIcons.status.warning} size={20} />,
      loading: <Spinner size={20} />,
      close: <Icon icon={dashboardIcons.control.close} />,
    }}
  />
}
