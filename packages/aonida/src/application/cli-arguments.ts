import { declarationName } from './declaration-name.js'

export interface CommandEffects {
  applicationConfig: 'none' | 'loads' | 'unknown'
  localWrites: readonly string[]
  database: 'none' | 'reads' | 'writes' | 'reads-writes' | 'conditional' | 'unknown'
  externalCalls: 'none' | 'database' | 'unknown'
  classification: 'read-only' | 'write' | 'mixed' | 'unclassified'
}

const noEffects: CommandEffects = {
  applicationConfig: 'unknown', localWrites: [], database: 'unknown',
  externalCalls: 'unknown', classification: 'unclassified',
}

function invalid(code = 'INVALID_ARGUMENTS') {
  return { code, meaning: 'Check the command usage and argument order.' }
}

/** Checks selected CLI argument forms without loading application configuration or running handlers. */
export function checkCommandArguments(
  name: string,
  args: readonly string[],
  aliases: ReadonlyMap<string, string>,
) {
  const command = aliases.get(name) ?? name
  let issue: { code: string, meaning: string } | undefined
  let effects = noEffects
  const [first, second, ...rest] = args

  switch (command) {
    case 'models':
    case 'app:info':
      if (args.length) issue = invalid()
      effects = { applicationConfig: 'loads', localWrites: [], database: 'none', externalCalls: 'none', classification: 'read-only' }
      break
    case 'docs':
      if (first !== 'search' || !second?.trim() || second.startsWith('-') || second.length > 128 || rest.length)
        issue = invalid()
      effects = { applicationConfig: 'none', localWrites: [], database: 'none', externalCalls: 'none', classification: 'read-only' }
      break
    case 'agents:update':
      if (args.length > 1 || (first !== undefined && first !== '--check')) issue = invalid()
      effects = {
        applicationConfig: 'none', localWrites: first === undefined ? ['AGENTS.md'] : [], database: 'none',
        externalCalls: 'none', classification: first === undefined ? 'write' : 'read-only',
      }
      break
    case 'types:generate':
      if (args.length > 2 || first?.startsWith('-') || (second !== undefined && second !== '--check') ||
        (second === '--check' && first === undefined)) issue = invalid()
      effects = {
        applicationConfig: 'loads', localWrites: first && second !== '--check' ? ['destination file'] : [],
        database: 'none', externalCalls: 'none', classification: first && second !== '--check' ? 'write' : 'read-only',
      }
      break
    case 'model:create': {
      const apply = second === '--apply'
      if (!first || !declarationName.test(first) ||
        (second !== undefined && (!apply || rest.length !== 1 || !/^[a-f0-9]{64}$/.test(rest[0]!)))) issue = invalid()
      effects = {
        applicationConfig: 'none', localWrites: apply ? ['model source file', 'app.config.ts'] : [],
        database: 'none', externalCalls: 'none', classification: apply ? 'write' : 'read-only',
      }
      break
    }
    case 'operation:create': {
      const flags = new Map<string, string>()
      const restArgs = args.slice(1)
      let malformed = restArgs.length % 2 !== 0
      for (let index = 0; index < restArgs.length; index += 2) {
        const flag = restArgs[index]
        const value = restArgs[index + 1]
        if (!['--module', '--permission', '--apply'].includes(flag ?? '') || !value || flags.has(flag!)) malformed = true
        else flags.set(flag!, value)
      }
      const owner = flags.get('--module')
      const permission = flags.get('--permission')
      const apply = flags.get('--apply')
      const valid = declarationName.test(first ?? '') && !!owner && declarationName.test(owner) && !!permission &&
        permission.startsWith(owner + ':') && /^[a-z][A-Za-z0-9]*$/.test(permission.slice(owner.length + 1)) &&
        (apply === undefined || /^[a-f0-9]{64}$/.test(apply))
      if (!valid || malformed) issue = invalid()
      const writes = apply !== undefined
      effects = {
        applicationConfig: 'none', localWrites: writes ? ['operation source', 'test source', 'module registration'] : [],
        database: 'none', externalCalls: 'none', classification: writes ? 'write' : 'read-only',
      }
      break
    }
    case 'job:create':
    case 'workflow:create':
    case 'field:create':
    case 'email:create':
    case 'page:create':
    case 'widget:create': {
      const flags = new Map<string, string>()
      const restArgs = args.slice(1)
      let malformed = restArgs.length % 2 !== 0
      for (let index = 0; index < restArgs.length; index += 2) {
        const flag = restArgs[index]
        const value = restArgs[index + 1]
        if (!['--module', '--permission', '--apply'].includes(flag ?? '') || !value || flags.has(flag!)) malformed = true
        else flags.set(flag!, value)
      }
      const owner = flags.get('--module')
      const permission = flags.get('--permission')
      const apply = flags.get('--apply')
      const valid = declarationName.test(first ?? '') && !!owner && declarationName.test(owner) &&
        (command === 'workflow:create' ? !!permission : permission === undefined) &&
        (permission === undefined || (permission.startsWith(owner + ':') && /^[a-z][A-Za-z0-9]*$/.test(permission.slice(owner.length + 1)))) &&
        (apply === undefined || /^[a-f0-9]{64}$/.test(apply))
      if (!valid || malformed) issue = invalid()
      const writes = apply !== undefined
      effects = {
        applicationConfig: 'none', localWrites: writes ? ['declaration source', 'module registration'] : [],
        database: 'none', externalCalls: 'none', classification: writes ? 'write' : 'read-only',
      }
      break
    }
    case 'test:create': {
      const apply = second === '--apply'
      if (!declarationName.test(first ?? '') ||
        (second !== undefined && (!apply || rest.length !== 1 || !/^[a-f0-9]{64}$/.test(rest[0]!)))) issue = invalid()
      const writes = apply
      effects = {
        applicationConfig: 'none', localWrites: writes ? ['module test'] : [],
        database: 'none', externalCalls: 'none', classification: writes ? 'write' : 'read-only',
      }
      break
    }
    case 'provider:create': {
      const kind = first
      const hasName = second !== undefined && second !== '--apply'
      const name = hasName ? second : kind
      const applyPosition = hasName ? rest[0] === '--apply' : second === '--apply'
      const revision = hasName ? rest[1] : rest[0]
      if ((kind !== 'email' && kind !== 'storage') || !declarationName.test(name ?? '') ||
        (applyPosition && !/^[a-f0-9]{64}$/.test(revision ?? '')) ||
        (!applyPosition && (second === '--apply' || rest.length > 0)) ||
        (applyPosition && (hasName ? rest.length !== 2 : rest.length !== 1)) ||
        (second !== undefined && second.startsWith('-') && second !== '--apply') ||
        (hasName && rest.length > 0 && rest[0] !== '--apply')) issue = invalid()
      const writes = applyPosition
      effects = { applicationConfig: 'none', localWrites: writes ? ['provider source'] : [], database: 'none', externalCalls: 'none', classification: writes ? 'write' : 'read-only' }
      break
    }
    case 'migration:review': {
      const valid = first === undefined || !first.startsWith('-')
      const database = second === '--database' && rest.length === 0
      if (!valid || (second !== undefined && !database) || (first === undefined && second !== undefined)) issue = invalid()
      effects = {
        applicationConfig: 'loads', localWrites: [], database: database ? 'conditional' : 'none',
        externalCalls: database ? 'database' : 'none', classification: 'read-only',
      }
      break
    }
    case 'migration:adopt': {
      const mode = second
      if (!first || !/^[a-zA-Z0-9_-]+$/.test(first) || first.startsWith('-') || rest.length || (mode !== undefined && mode !== '--dry-run' && mode !== '--baseline')) issue = invalid()
      const apply = mode === undefined
      effects = {
        applicationConfig: 'loads', localWrites: apply ? ['migration state'] : [],
        database: apply ? 'reads-writes' : 'reads', externalCalls: 'database',
        classification: apply ? 'write' : 'read-only',
      }
      break
    }
    default:
      issue = { code: 'UNSUPPORTED_COMMAND', meaning: 'Offline argument validation is unavailable for this command.' }
  }

  return {
    command,
    valid: !issue,
    issues: issue ? [issue] : [],
    effects: issue ? noEffects : effects,
    applicationCodeEffects: issue || effects.applicationConfig !== 'none' ? 'unknown' : 'none',
    executed: false as const,
  }
}
