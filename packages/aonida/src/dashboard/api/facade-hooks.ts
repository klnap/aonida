/** Browser contributions can extend a facade without mutating other consumers. */
export function composeDashboardFacade<Base extends object, Hooks extends Record<string, (...args: never[]) => unknown>>(
  base: Base, hooks: Hooks,
): Readonly<Base & Hooks> {
  for (const [name, hook] of Object.entries(hooks)) {
    if (!/^use[A-Z]\w*$/.test(name) || typeof hook !== 'function' || name in base)
      throw new TypeError('Invalid or duplicate Dashboard hook: ' + name)
  }
  return Object.freeze({ ...base, ...hooks })
}
