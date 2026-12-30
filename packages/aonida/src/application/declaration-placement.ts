/** Paths are relative to the application, including in an uninstalled generator preview. */
export function declarationPlacement(file: string) {
  const module = /^modules\/([a-z][A-Za-z0-9]{0,62})\/index\.ts$/.exec(file)
  if (!module && !/^models\/[a-z][A-Za-z0-9]{0,62}\.ts$/.test(file)) return
  return {
    owner: module?.[1] ?? 'application',
    test: file.replace(/\.ts$/, '.test.ts'),
    rule: 'Keep declaration tests beside the declaration. Import framework APIs from public aonida entries.',
  }
}
