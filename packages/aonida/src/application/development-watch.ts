const workerRestartInputs = /(?:^|\/)(?:app\.config\.ts|dashboard\.tsx|dashboard\/index\.tsx|notifications\/(?:emails|sms)\/i18n\/[^/]+\.ts|\.env(?:\..*)?)$/

/** Inputs that need a new server worker. Browser translations are handled by Dashboard HMR. */
export function developmentChangeRequiresWorkerRestart(path: string) {
  return workerRestartInputs.test(path)
}

export function invalidateDevelopmentHostAfterFacadeReload(
  exitCode: number,
  reloadExitCode: number,
  invalidate: () => void,
) {
  if (exitCode !== reloadExitCode) return false
  invalidate()
  return true
}
