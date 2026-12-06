/**
 * voight run [tool] [--model <id>] [--url <gateway>] [tool arguments...]
 *
 * The launcher's own flags are read before and right after the tool name.
 * The first argument it does not know, and everything after it (or after
 * `--`), goes to the tool untouched: `voight run codex exec "fix the test"`.
 */

export type Command =
  | { name: 'run'; tool?: string; model?: string; url?: string; toolArgs: string[] }
  | { name: 'login'; url?: string }
  | { name: 'logout' }
  | { name: 'update' }
  | { name: 'version' }
  | { name: 'help' }

export class UsageError extends Error {}

export function parseArgs(argv: string[]): Command {
  const [first, ...rest] = argv
  switch (first) {
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      return { name: 'help' }
    case 'version':
    case '--version':
    case '-v':
      return { name: 'version' }
    case 'run':
      return parseRun(rest)
    case 'login': {
      const flags = readFlags(rest, ['--url'])
      if (flags.rest.length) throw new UsageError(`Unknown argument for login: ${flags.rest[0]}`)
      return { name: 'login', ...(flags.values['--url'] ? { url: flags.values['--url'] } : {}) }
    }
    case 'logout':
      return { name: 'logout' }
    case 'update':
    case 'upgrade':
      return { name: 'update' }
    default:
      throw new UsageError(`Unknown command: ${first}. Run "voight help".`)
  }
}

function parseRun(args: string[]): Command {
  const out: { tool?: string; model?: string; url?: string } = {}
  let i = 0
  for (; i < args.length; i++) {
    const a = args[i]!
    if (a === '--') {
      i++
      break
    }
    const [flag, inline] = a.startsWith('--') && a.includes('=') ? [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)] : [a, undefined]
    if (flag === '--model' || flag === '--url') {
      const value = inline ?? args[++i]
      if (!value || (inline === undefined && value.startsWith('-'))) throw new UsageError(`${flag} needs a value`)
      if (flag === '--model') out.model = value
      else out.url = value
      continue
    }
    if (out.tool === undefined && !a.startsWith('-')) {
      out.tool = a
      continue
    }
    break
  }
  return { name: 'run', ...out, toolArgs: args.slice(i) }
}

function readFlags(args: string[], known: string[]): { values: Record<string, string>; rest: string[] } {
  const values: Record<string, string> = {}
  const rest: string[] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    const eq = a.indexOf('=')
    const flag = a.startsWith('--') && eq > 0 ? a.slice(0, eq) : a
    if (known.includes(flag)) {
      const value = eq > 0 && a.startsWith('--') ? a.slice(eq + 1) : args[++i]
      if (!value) throw new UsageError(`${flag} needs a value`)
      values[flag] = value
    } else rest.push(a)
  }
  return { values, rest }
}
