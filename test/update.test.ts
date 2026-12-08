import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { assetName, checkForUpdate, checksumFor, installedByHomebrew, isNewer, latestFromReleases, selfUpdate, updateCommand } from '../src/update.js'

const tmp = () => mkdtempSync(join(tmpdir(), 'voight-up-'))
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')
const ASSET = assetName() ?? 'voight-linux-x64.tar.gz'
// install.sh gives an Intel shell on Apple Silicon (Rosetta) the native arm64 build.
const rosetta = () => {
  try {
    return execFileSync('sysctl', ['-n', 'sysctl.proc_translated'], { encoding: 'utf8' }).trim() === '1'
  } catch {
    return false
  }
}
const INSTALLER_ASSET = process.platform === 'darwin' && process.arch === 'x64' && rosetta() ? 'voight-macos-arm64.tar.gz' : ASSET

const RELEASES = [
  { tag_name: 'v0.3.0', draft: true, prerelease: false },
  { tag_name: 'nightly', draft: false, prerelease: false },
  { tag_name: 'v0.2.0-rc.1', draft: false, prerelease: true },
  { tag_name: 'v0.1.2', draft: false, prerelease: false },
  { tag_name: 'v0.1.10', draft: false, prerelease: false },
]

test('versions compare as numbers', () => {
  assert.equal(isNewer('0.1.10', '0.1.9'), true)
  assert.equal(isNewer('0.1.0', '0.1.0'), false)
  assert.equal(isNewer('1.0.0', '0.9.9'), true)
  assert.equal(isNewer('junk', '0.1.0'), false)
})

test('latest release: skips drafts, pre-releases and tags that are not versions', () => {
  assert.equal(latestFromReleases(RELEASES), '0.1.10')
  assert.equal(latestFromReleases([{ tag_name: 'nightly' }, { tag_name: 'v0.2.0-rc.1' }]), null)
  assert.equal(latestFromReleases(null), null)
})

test('asset names and checksum lines', () => {
  assert.equal(assetName('darwin', 'arm64'), 'voight-macos-arm64.tar.gz')
  assert.equal(assetName('linux', 'x64'), 'voight-linux-x64.tar.gz')
  assert.equal(assetName('win32', 'x64'), 'voight-windows-x64.zip')
  assert.equal(assetName('win32', 'arm64'), 'voight-windows-x64.zip')
  assert.equal(assetName('win32', 'ia32'), null)
  const sums = `${'a'.repeat(64)}  voight-linux-x64.tar.gz\n${'b'.repeat(64)} *voight-macos-arm64.tar.gz\n`
  assert.equal(checksumFor(sums, 'voight-linux-x64.tar.gz'), 'a'.repeat(64))
  assert.equal(checksumFor(sums, 'voight-macos-arm64.tar.gz'), 'b'.repeat(64))
  assert.equal(checksumFor(sums, 'voight-macos-x64.tar.gz'), null)
})

const releasesFetch = (body: unknown) => (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch

test('daily check: asks GitHub at most once a day, remembers the answer', async () => {
  const now = 10 * 86_400_000
  const fresh = await checkForUpdate({ version: '0.1.0', now, fetch: releasesFetch(RELEASES), enabled: true })
  assert.deepEqual(fresh, { newer: '0.1.10', checkedAt: now, latest: '0.1.10' })
  let called = false
  const spy = (async () => {
    called = true
    return new Response('[]')
  }) as unknown as typeof fetch
  const cached = await checkForUpdate({ version: '0.1.0', now, lastCheck: now - 1000, known: '0.1.10', fetch: spy, enabled: true })
  assert.deepEqual(cached, { newer: '0.1.10' })
  assert.equal(called, false)
  assert.deepEqual(await checkForUpdate({ version: '0.1.0', now, fetch: spy, enabled: false }), { newer: null })
})

/** A fake release: a tar.gz holding `voight`, plus SHA256SUMS (optionally wrong). */
function fakeRelease(dir: string, content: string, opts: { badSum?: boolean; asset?: string } = {}) {
  const asset = opts.asset ?? ASSET
  const stage = join(dir, 'stage')
  execFileSync('mkdir', ['-p', stage])
  writeFileSync(join(stage, 'voight'), content)
  chmodSync(join(stage, 'voight'), 0o755)
  const archive = join(dir, asset)
  execFileSync('tar', ['-czf', archive, '-C', stage, 'voight'])
  const bytes = readFileSync(archive)
  const sums = `${opts.badSum ? 'f'.repeat(64) : sha(bytes)}  ${asset}\n`
  return { bytes, sums }
}

function serve(files: Record<string, Buffer | string>): Promise<{ server: Server; url: string }> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const body = files[req.url ?? '']
      if (body === undefined) {
        res.writeHead(404)
        return res.end('not found')
      }
      res.writeHead(200)
      res.end(body)
    })
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number }
      resolve({ server, url: `http://127.0.0.1:${port}` })
    })
  })
}

function out() {
  const s = new PassThrough()
  let text = ''
  s.on('data', (c) => (text += c))
  return { stream: s as unknown as NodeJS.WriteStream, text: () => text }
}

test('voight update: downloads, verifies and swaps the binary in place', { skip: process.platform === 'win32' }, async () => {
  const dir = tmp()
  const { bytes, sums } = fakeRelease(dir, '#!/bin/sh\necho new\n')
  const { server, url } = await serve({ [`/v0.1.10/${ASSET}`]: bytes, '/v0.1.10/SHA256SUMS': sums })
  try {
    const target = join(dir, 'voight')
    writeFileSync(target, '#!/bin/sh\necho old\n')
    const o = out()
    const code = await selfUpdate({ env: { VOIGHT_DOWNLOAD_URL: url }, fetch: async (u, init) => (new URL(String(u)).hostname === 'api.github.com' ? new Response(JSON.stringify(RELEASES)) : fetch(u, init)), out: o.stream, version: '0.1.0', execPath: target, isBinary: true })
    assert.equal(code, 0, o.text())
    assert.equal(readFileSync(target, 'utf8'), '#!/bin/sh\necho new\n')
    assert.match(o.text(), /Updated to voight 0\.1\.10/)
  } finally {
    server.close()
  }
})

test('voight update: refuses a download that does not match SHA256SUMS', { skip: process.platform === 'win32' }, async () => {
  const dir = tmp()
  const { bytes, sums } = fakeRelease(dir, '#!/bin/sh\necho evil\n', { badSum: true })
  const { server, url } = await serve({ [`/v0.1.10/${ASSET}`]: bytes, '/v0.1.10/SHA256SUMS': sums })
  try {
    const target = join(dir, 'voight')
    writeFileSync(target, 'old')
    const o = out()
    const code = await selfUpdate({ env: { VOIGHT_DOWNLOAD_URL: url, VOIGHT_VERSION: '0.1.10' }, fetch, out: o.stream, version: '0.1.0', execPath: target, isBinary: true })
    assert.equal(code, 1)
    assert.equal(readFileSync(target, 'utf8'), 'old')
    assert.match(o.text(), /checksum mismatch/)
  } finally {
    server.close()
  }
})

test('voight update: up to date, and not the binary', async () => {
  const o = out()
  assert.equal(await selfUpdate({ env: {}, fetch: releasesFetch(RELEASES), out: o.stream, version: '0.1.10', isBinary: true }), 0)
  assert.match(o.text(), /is the latest version/)
  const o2 = out()
  assert.equal(await selfUpdate({ env: {}, fetch: releasesFetch(RELEASES), out: o2.stream, version: '0.1.0', isBinary: false }), 1)
  assert.match(o2.text(), /voight\.xyz\/install/)
})

test('Homebrew installs: voight update leaves the Cellar alone and points to brew', async () => {
  const cellar = '/opt/homebrew/Cellar/voight/0.1.3/bin/voight'
  assert.equal(installedByHomebrew(cellar), true)
  assert.equal(installedByHomebrew('/home/linuxbrew/.linuxbrew/Cellar/voight/0.1.3/bin/voight'), true)
  assert.equal(installedByHomebrew('/Users/me/.local/bin/voight'), false)
  assert.equal(installedByHomebrew('/opt/homebrew/Cellar/voightish/1.0/bin/voight'), false)
  assert.equal(updateCommand(cellar), 'brew upgrade voight')
  assert.equal(updateCommand('/Users/me/.local/bin/voight'), 'voight update')
  let asked = false
  const o = out()
  const fetchSpy = (async () => {
    asked = true
    return new Response('[]')
  }) as typeof fetch
  assert.equal(await selfUpdate({ env: {}, fetch: fetchSpy, out: o.stream, version: '0.1.0', isBinary: true, execPath: cellar }), 1)
  assert.match(o.text(), /installed with Homebrew[\s\S]*brew upgrade voight/)
  assert.equal(asked, false, 'nothing is downloaded')
})

// ── install.sh against a fake release ───────────────────────────────────

/** Async on purpose: the fake release server runs in this same process and must keep answering. */
function runInstaller(env: Record<string, string>): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn('sh', [join(import.meta.dirname, '..', 'install.sh')], { env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: env.HOME ?? tmp(), ...env } })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (c) => (stdout += c))
    child.stderr.on('data', (c) => (stderr += c))
    child.on('close', (status) => resolve({ status, stdout, stderr }))
  })
}

test('install.sh: finds the latest release, checks it and installs it', { skip: process.platform === 'win32' }, async () => {
  const dir = tmp()
  const { bytes, sums } = fakeRelease(dir, '#!/bin/sh\necho installed-ok\n', { asset: INSTALLER_ASSET })
  // GitHub lists newest first; the script takes the first version tag and skips pre-releases.
  const releases = JSON.stringify([{ tag_name: 'v0.2.0-rc.1' }, { tag_name: 'v0.1.10' }, { tag_name: 'v0.1.2' }], null, 2)
  const { server, url } = await serve({ '/releases': releases, [`/v0.1.10/${INSTALLER_ASSET}`]: bytes, '/v0.1.10/SHA256SUMS': sums })
  try {
    const into = join(dir, 'bin')
    const r = await runInstaller({ VOIGHT_DOWNLOAD_URL: url, VOIGHT_RELEASES_API: `${url}/releases`, VOIGHT_INSTALL_DIR: into })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /Installing voight 0\.1\.10/)
    assert.match(r.stdout, /is not on your PATH/)
    assert.equal(execFileSync(join(into, 'voight'), { encoding: 'utf8' }), 'installed-ok\n')
  } finally {
    server.close()
  }
})

test('install.sh: a tampered download is refused and nothing is installed', { skip: process.platform === 'win32' }, async () => {
  const dir = tmp()
  const { bytes, sums } = fakeRelease(dir, '#!/bin/sh\necho evil\n', { badSum: true, asset: INSTALLER_ASSET })
  const { server, url } = await serve({ [`/v0.1.10/${INSTALLER_ASSET}`]: bytes, '/v0.1.10/SHA256SUMS': sums })
  try {
    const into = join(dir, 'bin')
    const r = await runInstaller({ VOIGHT_DOWNLOAD_URL: url, VOIGHT_VERSION: '0.1.10', VOIGHT_INSTALL_DIR: into })
    assert.notEqual(r.status, 0)
    assert.match(r.stderr, /checksum mismatch/)
    assert.equal(existsSync(join(into, 'voight')), false)
  } finally {
    server.close()
  }
})

test('install.sh: says "voight run" when the folder is already on PATH', { skip: process.platform === 'win32' }, async () => {
  const dir = tmp()
  const { bytes, sums } = fakeRelease(dir, '#!/bin/sh\necho ok\n', { asset: INSTALLER_ASSET })
  const { server, url } = await serve({ [`/v0.1.10/${INSTALLER_ASSET}`]: bytes, '/v0.1.10/SHA256SUMS': sums })
  try {
    const into = join(dir, 'bin')
    const r = await runInstaller({ VOIGHT_DOWNLOAD_URL: url, VOIGHT_VERSION: 'v0.1.10', VOIGHT_INSTALL_DIR: into, PATH: `${into}:${process.env.PATH}` })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /Run: voight run/)
  } finally {
    server.close()
  }
})

test('voight update on Windows: the running exe is set aside as .old, the new one takes its place', { skip: process.platform === 'win32' }, async () => {
  const dir = tmp()
  const stage = join(dir, 'stage')
  execFileSync('mkdir', ['-p', stage])
  writeFileSync(join(stage, 'voight.exe'), 'new-exe')
  const zip = join(dir, 'voight-windows-x64.zip')
  execFileSync('tar', ['-a', '-cf', zip, '-C', stage, 'voight.exe'])
  const bytes = readFileSync(zip)
  const { server, url } = await serve({ '/v0.1.10/voight-windows-x64.zip': bytes, '/v0.1.10/SHA256SUMS': `${sha(bytes)}  voight-windows-x64.zip\n` })
  try {
    const target = join(dir, 'voight.exe')
    writeFileSync(target, 'old-exe')
    const o = out()
    const code = await selfUpdate({ env: { VOIGHT_DOWNLOAD_URL: url, VOIGHT_VERSION: '0.1.10' }, fetch, out: o.stream, version: '0.1.0', execPath: target, isBinary: true, platform: 'win32' })
    assert.equal(code, 0, o.text())
    assert.equal(readFileSync(target, 'utf8'), 'new-exe')
    assert.equal(readFileSync(`${target}.old`, 'utf8'), 'old-exe')
  } finally {
    server.close()
  }
})

test('not the binary on Windows: points to the PowerShell installer', async () => {
  const o = out()
  assert.equal(await selfUpdate({ env: {}, fetch: releasesFetch(RELEASES), out: o.stream, version: '0.1.0', isBinary: false, platform: 'win32' }), 1)
  assert.match(o.text(), /irm https:\/\/voight\.xyz\/install\.ps1 \| iex/)
})
