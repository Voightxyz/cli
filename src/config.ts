import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * Where the launcher keeps its two small files:
 *
 *   credentials.json   the Voight key of this computer (mode 0600, only your user can read it)
 *   state.json         the last model you picked and when updates were last checked
 *
 * Nothing else is written, and never anything inside a tool's own config.
 */

export type Env = Record<string, string | undefined>

export function configDir(env: Env = process.env, platform: NodeJS.Platform = process.platform, home: string = homedir()): string {
  if (platform === 'win32') return join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'voight')
  return join(env.XDG_CONFIG_HOME || join(home, '.config'), 'voight')
}

export type KeySource = 'env' | 'file'

/** `VOIGHT_API_KEY` wins over the stored key, so servers and CI need no file. */
export function readKey(dir: string, env: Env = process.env): { key: string; source: KeySource } | null {
  const fromEnv = env.VOIGHT_API_KEY?.trim()
  if (fromEnv) return { key: fromEnv, source: 'env' }
  const stored = readJson(join(dir, 'credentials.json'))
  const key = typeof stored?.apiKey === 'string' ? stored.apiKey.trim() : ''
  return key ? { key, source: 'file' } : null
}

export function saveKey(dir: string, key: string): void {
  writePrivate(dir, 'credentials.json', JSON.stringify({ apiKey: key }, null, 2) + '\n')
}

export function deleteKey(dir: string): boolean {
  const path = join(dir, 'credentials.json')
  const existed = readJson(path) !== null
  rmSync(path, { force: true })
  return existed
}

export type State = { lastModel?: string; updateCheckedAt?: number; latestVersion?: string }

export function readState(dir: string): State {
  const raw = readJson(join(dir, 'state.json'))
  if (!raw) return {}
  const state: State = {}
  if (typeof raw.lastModel === 'string') state.lastModel = raw.lastModel
  if (typeof raw.updateCheckedAt === 'number') state.updateCheckedAt = raw.updateCheckedAt
  if (typeof raw.latestVersion === 'string') state.latestVersion = raw.latestVersion
  return state
}

export function writeState(dir: string, patch: State): void {
  try {
    writePrivate(dir, 'state.json', JSON.stringify({ ...readState(dir), ...patch }, null, 2) + '\n')
  } catch {
    // Remembering the last model is a convenience: never fail a launch over it.
  }
}

function readJson(path: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** Write through a temp file and a rename, readable by the owner only. */
function writePrivate(dir: string, name: string, content: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const target = join(dir, name)
  const temp = join(dir, `.${name}.${process.pid}.tmp`)
  writeFileSync(temp, content, { mode: 0o600 })
  try {
    chmodSync(temp, 0o600)
  } catch {
    // Windows has no POSIX modes; the profile folder is already per user.
  }
  renameSync(temp, target)
}
