import { accessSync, constants, statSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import type { Env } from './config.js'

/** The full path of `command` on PATH, or null. On Windows, PATHEXT is tried (`codex.cmd`). */
export function findExecutable(command: string, env: Env = process.env, platform: NodeJS.Platform = process.platform): string | null {
  const dirs = (env.PATH ?? env.Path ?? '').split(platform === 'win32' ? ';' : delimiter).filter(Boolean)
  // Windows runs only files with a PATHEXT extension (npm also writes an extensionless shim, for Git Bash).
  const pathext = (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
  const hasExt = pathext.some((e) => command.toLowerCase().endsWith(e.toLowerCase()))
  const exts = platform === 'win32' ? (hasExt ? [''] : pathext) : ['']
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, command + ext)
      if (isExecutable(candidate, platform)) return candidate
    }
  }
  return null
}

function isExecutable(path: string, platform: NodeJS.Platform): boolean {
  try {
    if (!statSync(path).isFile()) return false
    if (platform !== 'win32') accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}
