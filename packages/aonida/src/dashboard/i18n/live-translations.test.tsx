// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { I18nextProvider, useTranslation } from 'react-i18next'
import { useForm } from 'react-hook-form'
import { expect, test, vi } from 'vite-plus/test'
import { createDashboardI18n, refreshDashboardResources, registerDashboardResources } from './runtime.js'

test('invalid and repaired dictionaries preserve the mounted dirty editor and focus', async () => {
  const instance = createDashboardI18n()
  const resources = (label: string) => ({
    defaultLanguage: 'en', languages: { en: {} }, translations: {},
    moduleTranslations: { en: { modules: { orders: { save: label } } } },
  })
  await registerDashboardResources(instance, 'local', resources('Save'))
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  function Editor() {
    const { t } = useTranslation('dashboard')
    const { register, formState: { isDirty } } = useForm({ defaultValues: { title: '' } })
    return <form data-dirty={isDirty}><input {...register('title')} /><button>{t('modules.orders.save')}</button></form>
  }
  try {
    await act(async () => root.render(<I18nextProvider i18n={instance}><Editor /></I18nextProvider>))
    const input = container.querySelector('input')!
    input.focus()
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Unpublished title')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(container.textContent).toBe('Save')
    await act(async () => {
      expect(await refreshDashboardResources(instance, 'local', { ...resources('Broken'), defaultLanguage: 'unknown' })).toBe(false)
    })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('update rejected'))
    expect(container.textContent).toBe('Save')
    await act(async () => {
      expect(await refreshDashboardResources(instance, 'local', resources('Store'))).toBe(true)
    })
    expect(container.textContent).toBe('Store')
    expect(container.querySelector('input')).toBe(input)
    expect(input.value).toBe('Unpublished title')
    expect(document.activeElement).toBe(input)
    expect(container.querySelector('form')?.dataset.dirty).toBe('true')
  } finally {
    warn.mockRestore()
    await act(async () => root.unmount())
    container.remove()
  }
})
