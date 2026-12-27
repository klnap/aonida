import { createFormHookContexts, createFormHook } from '@tanstack/react-form'

export const { fieldContext, formContext, useFieldContext, useFormContext } = createFormHookContexts()
export const { useAppForm } = createFormHook({
  fieldContext, formContext, fieldComponents: {}, formComponents: {},
})
export { useField, useStore } from '@tanstack/react-form'
