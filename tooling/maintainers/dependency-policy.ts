import { spawnSync } from 'node:child_process'

type Audit = { status: number | null; stdout: string; stderr: string }
type Finding = { package: string; advisory: string; severity: string }

export function parseAudit({ status, stdout, stderr }: Audit): Finding[] {
  if (stderr || (status !== 0 && status !== 1)) throw Error('Audit execution failed')
  const report = JSON.parse(stdout)
  if (!report || typeof report !== 'object' || Array.isArray(report))
    throw Error('Invalid audit report')
  const findings: Finding[] = []
  for (const [name, entries] of Object.entries(report)) {
    if (!name || !Array.isArray(entries) || !entries.length) throw Error('Invalid advisory list')
    for (const item of entries) {
      if (
        !Number.isSafeInteger(item?.id) ||
        typeof item.title !== 'string' ||
        !item.title ||
        typeof item.vulnerable_versions !== 'string' ||
        !item.vulnerable_versions ||
        !['low', 'moderate', 'medium', 'high', 'critical'].includes(item.severity) ||
        typeof item.url !== 'string' ||
        !/^https:\/\/github\.com\/advisories\/GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/.test(
          item.url,
        )
      )
        throw Error('Invalid advisory')
      findings.push({
        package: name,
        advisory: item.url.split('/').at(-1)!,
        severity: item.severity,
      })
    }
  }
  if (status !== Number(findings.length > 0)) throw Error('Audit exit status contradicts report')
  return findings
}

export function evaluate(findings: Finding[]) {
  return findings.filter(({ severity }) => severity === 'high' || severity === 'critical')
}

if (import.meta.main) {
  const mode = process.argv[2]
  if (mode !== 'integration' && mode !== 'release') throw Error('Expected integration or release')
  for (const cwd of ['.', '.github/clients']) {
    const result = spawnSync('bun', ['audit', '--json'], {
      cwd,
      encoding: 'utf8',
      timeout: 90000,
      maxBuffer: 8 * 1024 * 1024,
    })
    console.log('Raw audit', cwd, result.status, JSON.stringify(result.stdout))
    if (result.stderr) console.error(JSON.stringify(result.stderr))
    try {
      if (result.error) throw result.error
      const findings = parseAudit(result)
      for (const f of findings) {
        if (['low', 'moderate', 'medium'].includes(f.severity))
          console.log(
            'Non-blocking, assess reachability before merge',
            f.package,
            f.advisory,
            f.severity,
          )
      }
      const blocked = evaluate(findings)
      console.log('Decision', cwd, mode, { findings: findings.length, blocked })
      if (blocked.length) process.exitCode = 1
    } catch (error) {
      console.error('Audit blocked', cwd, error)
      process.exitCode = 1
    }
  }
}
