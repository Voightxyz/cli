import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdtempSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isSea } from 'node:sea'
import type { Env } from './config.js'
import type { Fetch } from './gateway.js'

/**
 * Releases live on GitHub (github.com/Voightxyz/cli), tagged `v<version>`,
 * each with one archive per platform and a SHA256SUMS file. `voight update`
 * and the install scripts read the same files.
 */

export const REPO = 'Voightxyz/cli'
const RELEASES_API = `https://api.github.com/repos/${REPO}/releases?per_page=30`
const DOWNLOADS = `https://github.com/${REPO}/releases/download`
const DAY_MS = 24 * 60 * 60 * 1000

export function parseVersion(v: string): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v.trim())
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

/** True when `candidate` is a higher version than `current`. */
export function isNewer(candidate: string, current: string): boolean {
  const a = parseVersion(candidate)
  const b = parseVersion(current)
  if (!a || !b) return false
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! > b[i]!
  return false
}

/** The newest published release in the GitHub releases list (drafts and pre-releases are skipped). */
export function latestFromReleases(body: unknown): string | null {
  if (!Array.isArray(body)) return null
  let best: string | null = null
  for (const r of body) {
    if (!r || typeof r !== 'object') continue
    const { tag_name: tag, draft, prerelease } = r as { tag_name?: unknown; draft?: unknown; prerelease?: unknown }
    if (draft || prerelease || typeof tag !== 'string' || !tag.startsWith('v')) continue
    const v = tag.slice(1)
    if (parseVersion(v) && (!best || isNewer(v, best))) best = v
  }
  return best
}

/** The latest launcher version; `null` when none is published, `undefined` when GitHub could not be reached. */
export async function latestVersion(fetchImpl: Fetch = fetch, timeoutMs = 10_000): Promise<string | null | undefined> {
  try {
    const res = await fetchImpl(RELEASES_API, { headers: { accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) return undefined
    return latestFromReleases(await res.json())
  } catch {
    return undefined
  }
}

export function assetName(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string | null {
  // Windows on ARM runs the x64 build.
  if (platform === 'win32') return arch === 'x64' || arch === 'arm64' ? 'voight-windows-x64.zip' : null
  const os = platform === 'darwin' ? 'macos' : platform === 'linux' ? 'linux' : null
  const cpu = arch === 'arm64' ? 'arm64' : arch === 'x64' ? 'x64' : null
  return os && cpu ? `voight-${os}-${cpu}.tar.gz` : null
}

export const INSTALL_HINT = {
  unix: 'curl -fsSL https://voight.xyz/install | sh',
  windows: 'irm https://voight.xyz/install.ps1 | iex',
}

/** The hash for `asset` in a `sha256sum` listing ("<hash>  <file>"). */
export function checksumFor(sums: string, asset: string): string | null {
  for (const line of sums.split('\n')) {
    const m = /^([a-f0-9]{64})\s+\*?(.+)$/.exec(line.trim())
    if (m && m[2] === asset) return m[1]!
  }
  return null
}

export type UpdateDeps = {
  env: Env
  fetch: Fetch
  out: NodeJS.WriteStream
  version: string
  /** The running binary, replaced in place. */
  execPath?: string
  isBinary?: boolean
  platform?: NodeJS.Platform
}

/** voight update: download, verify and swap in the latest binary. */
export async function selfUpdate(d: UpdateDeps): Promise<number> {
  const isBinary = d.isBinary ?? safeIsSea()
  const platform = d.platform ?? process.platform
  if (!isBinary) {
    d.out.write(`This copy of voight runs on Node, not as the installed binary. Update it the way you installed it, or install the binary with:\n  ${platform === 'win32' ? INSTALL_HINT.windows : INSTALL_HINT.unix}\n`)
    return 1
  }
  const target = d.execPath ?? process.execPath
  // Homebrew owns its copy: replacing the file inside the Cellar would leave brew with the wrong version.
  if (installedByHomebrew(target)) {
    d.out.write('This voight was installed with Homebrew. Update it with:\n  brew upgrade voight\n')
    return 1
  }
  const latest = d.env.VOIGHT_VERSION?.replace(/^v/, '') || (await latestVersion(d.fetch))
  if (latest === undefined) {
    d.out.write('Could not check for a new version (GitHub did not answer). Try again in a minute.\n')
    return 1
  }
  if (latest === null) {
    d.out.write('No voight release is published yet.\n')
    return 1
  }
  if (!d.env.VOIGHT_VERSION && !isNewer(latest, d.version)) {
    d.out.write(`voight ${d.version} is the latest version.\n`)
    return 0
  }
  const asset = assetName(platform)
  if (!asset) {
    d.out.write(`No voight binary for ${process.platform}-${process.arch} yet.\n`)
    return 1
  }
  const base = `${d.env.VOIGHT_DOWNLOAD_URL || DOWNLOADS}/v${latest}`
  // Work next to the binary so the final rename stays on one filesystem.
  const work = mkdtempSync(join(dirname(target), '.voight-update-'))
  try {
    d.out.write(`Updating voight ${d.version} → ${latest}…\n`)
    const [archive, sums] = await Promise.all([download(d.fetch, `${base}/${asset}`), download(d.fetch, `${base}/SHA256SUMS`)])
    const expected = checksumFor(sums.toString('utf8'), asset)
    const actual = createHash('sha256').update(archive).digest('hex')
    if (!expected || expected !== actual) throw new Error(`checksum mismatch for ${asset}: the download is not the published file`)
    writeFileSync(join(work, asset), archive)
    await untar(join(work, asset), work)
    const fresh = join(work, platform === 'win32' ? 'voight.exe' : 'voight')
    if (!statSync(fresh, { throwIfNoEntry: false })?.isFile()) throw new Error('the archive does not hold the voight binary')
    if (platform === 'win32') {
      // A running .exe cannot be overwritten, but it can be renamed: set it aside (removed on the next run).
      const old = `${target}.old`
      rmSync(old, { force: true })
      renameSync(target, old)
      try {
        renameSync(fresh, target)
      } catch (err) {
        renameSync(old, target)
        throw err
      }
    } else {
      chmodSync(fresh, 0o755)
      renameSync(fresh, target)
    }
    d.out.write(`Updated to voight ${latest}.\n`)
    return 0
  } catch (err) {
    d.out.write(`Update failed: ${err instanceof Error ? err.message : String(err)}\n`)
    return 1
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

async function download(fetchImpl: Fetch, url: string): Promise<Buffer> {
  const res = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(120_000) })
  if (!res.ok) throw new Error(`${res.status} from ${url}`)
  return Buffer.from(await res.arrayBuffer())
}

/** tar.gz on macOS/Linux; on Windows the built-in tar.exe (bsdtar) also reads .zip. */
function untar(file: string, dir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile('tar', ['-xf', file, '-C', dir], (err) => (err ? reject(new Error(`could not unpack the archive: ${err.message}`)) : resolve()))
  })
}

function safeIsSea(): boolean {
  try {
    return isSea()
  } catch {
    return false
  }
}

/**
 * A once-a-day check, cheap and silent on failure. Returns the newer version
 * to mention, if any. `lastCheck`/`known` come from state.json.
 */
export async function checkForUpdate(opts: { version: string; lastCheck?: number; known?: string; now: number; fetch: Fetch; enabled: boolean }): Promise<{ newer: string | null; checkedAt?: number; latest?: string }> {
  if (!opts.enabled) return { newer: null }
  let latest = opts.known
  let checkedAt: number | undefined
  if (!opts.lastCheck || opts.now - opts.lastCheck > DAY_MS) {
    const fresh = await latestVersion(opts.fetch, 1500)
    if (fresh) {
      latest = fresh
      checkedAt = opts.now
    }
  }
  return { newer: latest && isNewer(latest, opts.version) ? latest : null, ...(checkedAt ? { checkedAt, latest: latest! } : {}) }
}

/** True when this binary is Homebrew's (`brew install voightxyz/tap/voight` puts it in Cellar/voight/<version>/bin). */
export function installedByHomebrew(execPath: string = process.execPath): boolean {
  let path = execPath
  try {
    path = realpathSync(execPath)
  } catch {
    // Not on disk (tests) or unreadable: judge by the path as given.
  }
  return /[\\/]Cellar[\\/]voight[\\/]/.test(path)
}

/** The command that updates this copy. */
export function updateCommand(execPath: string = process.execPath): string {
  return installedByHomebrew(execPath) ? 'brew upgrade voight' : 'voight update'
}

export function isInstalledBinary(): boolean {
  return safeIsSea()
}
