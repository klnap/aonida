import { createHash } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'

export function digest(bytes: Buffer) {
  return { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
}

export async function inspectArtifact(path: string) {
  try {
    const info = await lstat(path, { bigint: true })
    if (!info.isFile()) return { state: 'unmanaged' } as const
    const revision = [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':')
    return { state: 'present', revision, ...digest(await readFile(path)) } as const
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { state: 'missing' } as const
    return { state: 'unavailable' } as const
  }
}

export async function compareArtifact(path: string, before: Awaited<ReturnType<typeof inspectArtifact>>, content: string) {
  const expected = digest(Buffer.from(content))
  const after = await inspectArtifact(path)
  const actual = before.state === 'present' ? { state: before.state, bytes: before.bytes, sha256: before.sha256 } : before
  const status = before.state !== after.state || (before.state === 'present' && after.state === 'present' &&
    (before.revision !== after.revision || before.sha256 !== after.sha256))
    ? 'changed-during-inspection'
    : before.state !== 'present' ? before.state
    : before.sha256 === expected.sha256 ? 'current' : 'different'
  return { expected, actual, status }
}
