/**
 * Windows: tools installed with npm are `.cmd` shims, which only cmd.exe can
 * run. Arguments then go through cmd's parser, once for the command line and
 * once more when the shim expands `%*`, so quotes and characters such as
 * `& | < > ^ %` must be escaped for both. This follows cross-spawn's approach
 * (https://github.com/moxystudio/node-cross-spawn, based on
 * https://qntm.org/cmd): quote each argument the way CommandLineToArgvW reads
 * it, then caret-escape cmd's metacharacters twice.
 */

const META = /([()\][%!^"`<>&|;, *?])/g

/** The shim's own path: carets before metacharacters (spaces in "Program Files" included). */
export function escapeCommand(command: string): string {
  return command.replace(META, '^$1')
}

export function escapeArgument(arg: string, doubleEscape = true): string {
  // Backslashes before a quote are doubled and the quote escaped; trailing backslashes doubled too.
  let a = arg.replace(/(\\*)"/g, '$1$1\\"')
  a = a.replace(/(\\*)$/, '$1$1')
  a = `"${a}"`
  a = a.replace(META, '^$1')
  if (doubleEscape) a = a.replace(META, '^$1')
  return a
}

export function needsCmd(command: string): boolean {
  return /\.(cmd|bat)$/i.test(command)
}

/** cmd.exe arguments for running a `.cmd`/`.bat` with `args`; pass `windowsVerbatimArguments: true`. */
export function cmdInvocation(command: string, args: string[]): string[] {
  const line = [escapeCommand(command), ...args.map((a) => escapeArgument(a))].join(' ')
  return ['/d', '/s', '/c', `"${line}"`]
}
