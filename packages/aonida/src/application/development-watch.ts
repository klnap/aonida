const browserDashboard = /(?:^|\/)dashboard\/(?!index\.tsx?$).+\.(?:[cm]?[jt]sx?|css|scss|json)$/
const ignoredSource = /(?:^|\/)(?:docs|test|tests|__tests__|coverage|dist)(?:\/|$)|\.(?:test|spec)\.[cm]?[jt]sx?$/
const serverSource = /\.[cm]?[jt]sx?$/
const configuration = /(?:^|\/)(?:app\.config\.[cm]?ts|\.env(?:\..*)?)$/

/** Restart for server source and configuration edits while Dashboard modules keep HMR. */
export function developmentChangeRequiresWorkerRestart(path: string) {
  if (configuration.test(path)) return true
  if (ignoredSource.test(path) || browserDashboard.test(path) || !serverSource.test(path)) return false
  return true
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
