// Windows end to end, run in CI (windows-latest) after building voight.exe:
//
//   1. install.ps1 through `irm … | iex`, in PowerShell 7 and Windows PowerShell 5.1,
//      from a fake release; the user PATH is updated; a tampered archive is refused.
//   2. The installed voight.exe opens Aider, Claude Code, Codex, Crush, Goose, Oh My Pi,
//      OpenCode and Pi (npm .cmd shims, and native .exe files) against the real gateway
//      engine, which forwards to a fake upstream. A message with quotes, & and % must reach the gateway intact (cmd.exe
//      escaping), with the right model and key. An OPENAI_BASE_URL in the environment
//      (a trap on 4999) must never receive a call.
//
// No real keys: the token is random and only lives in this run.
//
//   node test/e2e/windows-e2e.mjs <path to voight-windows-x64.zip> <expected version>

import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const [zipPath, expectedVersion] = process.argv.slice(2)
if (!zipPath || !expectedVersion) throw new Error('usage: windows-e2e.mjs <zip> <version>')
const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..', '..')
const TOKEN = `vk_e2e_${randomBytes(16).toString('hex')}`
const MODEL = 'qwen/qwen3.8-27b'
const MESSAGE = 'Reply with one word & nothing "else" 100%'
const failures = []
const check = (ok, what) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`)
  if (!ok) failures.push(what)
}
const listen = (server, port) => new Promise((r) => server.listen(port, '127.0.0.1', r))

// ── a trap (4999), fake upstream (4001) and the logging front (4100) ────
const trap = []
await listen(createServer((req, res) => { trap.push(req.url); res.writeHead(500); res.end() }), 4999)
const hits = []
await listen(
  createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const p = JSON.parse(body || '{}')
      const base = { id: 'c1', object: 'chat.completion.chunk', created: 1, model: p.model }
      if (p.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: 'VOIGHT-OK' }, finish_reason: null }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ ...base, choices: [], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } })}\n\n`)
        res.end('data: [DONE]\n\n')
      } else {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ id: 'c1', object: 'chat.completion', created: 1, model: p.model, choices: [{ index: 0, message: { role: 'assistant', content: 'VOIGHT-OK' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } }))
      }
    })
  }),
  4001,
)
await listen(
  createServer((req, res) => {
    const auth = req.headers.authorization ?? ''
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ object: 'list', data: [{ id: MODEL, name: 'Qwen 3.8 27B', context_length: 131072, max_output_tokens: 16384, pricing: { prompt: '0.0000002', completion: '0.000002' } }] }))
    }
    if (req.method === 'GET' && req.url === '/v1/key') {
      res.writeHead(auth === `Bearer ${TOKEN}` ? 200 : 401)
      return res.end('{}')
    }
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      let model = null
      try { model = JSON.parse(body).model } catch {}
      hits.push({ path: req.url, model, authOk: auth === `Bearer ${TOKEN}`, xApiKey: req.headers['x-api-key'] ?? null, body, ua: String(req.headers['user-agent'] ?? '') })
      const fwd = request({ host: '127.0.0.1', port: 4000, method: req.method, path: req.url, headers: { ...req.headers, host: '127.0.0.1:4000' } }, (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers)
        up.pipe(res)
      })
      fwd.on('error', () => { res.writeHead(502); res.end() })
      fwd.end(body)
    })
  }),
  4100,
)

// ── the real gateway engine (4000, @voightxyz/gateway from npm), requiring the token ──
const engine = spawn(process.execPath, [join(root, 'node_modules', '@voightxyz', 'gateway', 'dist', 'bin.js'), '--upstream', 'http://127.0.0.1:4001/v1', '--model', MODEL, '--auth-token-env', 'E2E_TOKEN', '--port', '4000'], { env: { ...process.env, E2E_TOKEN: TOKEN }, stdio: 'ignore' })
await new Promise((r) => setTimeout(r, 2000))

// ── fake release (4200) ─────────────────────────────────────────────────
const zip = readFileSync(zipPath)
const sha = createHash('sha256').update(zip).digest('hex')
const files = {
  '/releases': JSON.stringify([{ tag_name: 'v9.0.0-rc.1', draft: false, prerelease: true }, { tag_name: `v${expectedVersion}`, draft: false, prerelease: false }, { tag_name: 'v0.0.9', draft: false, prerelease: false }]),
  '/install.ps1': readFileSync(join(root, 'install.ps1')),
  [`/good/v${expectedVersion}/voight-windows-x64.zip`]: zip,
  [`/good/v${expectedVersion}/SHA256SUMS`]: `${sha}  voight-windows-x64.zip\n`,
  [`/bad/v${expectedVersion}/voight-windows-x64.zip`]: zip,
  [`/bad/v${expectedVersion}/SHA256SUMS`]: `${'0'.repeat(64)}  voight-windows-x64.zip\n`,
}
await listen(
  createServer((req, res) => {
    const body = files[req.url ?? '']
    res.writeHead(body === undefined ? 404 : 200)
    res.end(body ?? 'not found')
  }),
  4200,
)

const work = mkdtempSync(join(tmpdir(), 'voight-e2e-'))

/** Async on purpose: the fake servers above run in this process and must keep answering. */
const run = (cmd, args, opts = {}) =>
  new Promise((done) => {
    const child = spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (c) => (stdout += c))
    child.stderr.on('data', (c) => (stderr += c))
    const timer = opts.timeout ? setTimeout(() => child.kill(), opts.timeout) : null
    child.on('error', (err) => done({ status: -1, stdout, stderr: String(err) }))
    child.on('close', (status) => {
      if (timer) clearTimeout(timer)
      done({ status, stdout, stderr })
    })
  })

const installer = (shell, dir, extra = {}) =>
  run(shell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', 'irm http://127.0.0.1:4200/install.ps1 | iex'], {
    env: { ...process.env, VOIGHT_DOWNLOAD_URL: 'http://127.0.0.1:4200/good', VOIGHT_RELEASES_API: 'http://127.0.0.1:4200/releases', VOIGHT_INSTALL_DIR: dir, ...extra },
  })

// 1. Installer, in both PowerShells.
let voight = null
for (const shell of ['pwsh', 'powershell']) {
  const dir = join(work, `bin-${shell}`)
  const r = await installer(shell, dir, shell === 'powershell' ? { VOIGHT_NO_MODIFY_PATH: '1' } : {})
  const exe = join(dir, 'voight.exe')
  check(r.status === 0 && existsSync(exe), `${shell}: irm | iex installs voight.exe${r.status !== 0 ? `\n${r.stdout}\n${r.stderr}` : ''}`)
  check(r.stdout.includes(`Installing voight ${expectedVersion} `), `${shell}: picks v${expectedVersion}, the newest published release`)
  if (existsSync(exe)) {
    const v = spawnSync(exe, ['--version'], { encoding: 'utf8' })
    check(v.stdout.trim() === expectedVersion, `${shell}: installed voight.exe runs (--version ${v.stdout.trim()})`)
    voight ??= exe
  }
  if (shell === 'pwsh') {
    const reg = spawnSync('reg', ['query', 'HKCU\\Environment', '/v', 'Path'], { encoding: 'utf8' }).stdout.toLowerCase()
    check(reg.includes(dir.toLowerCase()) && /Added .* to your user PATH/.test(r.stdout), 'pwsh: the folder is added to the user PATH, and it says so')
  } else {
    check(/is not on your PATH/.test(r.stdout), 'powershell: VOIGHT_NO_MODIFY_PATH=1 leaves PATH alone')
  }
}
const badDir = join(work, 'bin-bad')
const bad = await installer('pwsh', badDir, { VOIGHT_DOWNLOAD_URL: 'http://127.0.0.1:4200/bad', VOIGHT_NO_MODIFY_PATH: '1' })
check(bad.status !== 0 && !existsSync(join(badDir, 'voight.exe')) && /checksum mismatch/.test(bad.stdout + bad.stderr), 'a tampered archive is refused and nothing is installed')

// 2. The tools, through the installed voight.exe.
const tools = [
  { id: 'aider', args: ['--message', MESSAGE, '--no-git', '--yes-always', '--no-check-update', '--no-analytics'], path: '/v1/chat/completions' },
  { id: 'claude', args: ['-p', MESSAGE], path: '/v1/messages' },
  { id: 'codex', args: ['exec', '--skip-git-repo-check', MESSAGE], path: '/v1/responses' },
  { id: 'crush', args: ['run', MESSAGE], path: '/v1/chat/completions' },
  { id: 'goose', args: ['run', '-t', MESSAGE], path: '/v1/chat/completions' },
  { id: 'omp', args: ['-p', MESSAGE], path: '/v1/chat/completions' },
  { id: 'opencode', args: ['run', MESSAGE], path: '/v1/chat/completions' },
  { id: 'pi', args: ['-p', MESSAGE], path: '/v1/chat/completions' },
]
const escaped = JSON.stringify(MESSAGE).slice(1, -1)
for (const t of tools) {
  if (!voight) break
  const before = hits.length
  const r = await run(voight, ['run', t.id, ...t.args], {
    cwd: work,
    env: { ...process.env, VOIGHT_API_KEY: TOKEN, VOIGHT_GATEWAY_URL: 'http://127.0.0.1:4100', ANTHROPIC_API_KEY: 'sk-ant-should-never-leave', OPENAI_API_KEY: 'sk-openai-should-never-leave', OPENAI_BASE_URL: 'http://127.0.0.1:4999/v1' },
    timeout: 240_000,
  })
  const mine = hits.slice(before).filter((h) => h.path?.startsWith(t.path))
  check(r.status === 0 && /VOIGHT-OK/.test(r.stdout + r.stderr), `${t.id}: opens through voight.exe and answers${r.status !== 0 ? `\n${(r.stdout + r.stderr).slice(-2000)}` : ''}`)
  check(mine.length > 0 && mine.every((h) => h.model === MODEL && h.authOk), `${t.id}: sends the chosen model and the Voight key (${mine.length} calls)`)
  check(mine.some((h) => h.body.includes(escaped)), `${t.id}: the message with quotes, & and % arrives intact`)
  check(hits.slice(before).every((h) => !String(h.xApiKey ?? '').startsWith('sk-ant')), `${t.id}: an Anthropic key in the environment never reaches the gateway`)
  check(trap.length === 0, `${t.id}: nothing goes to an inherited OPENAI_BASE_URL`)
  if (t.id === 'omp') check(hits.slice(before).every((h) => h.path?.startsWith(t.path)), `omp: no probing of other routes on the gateway (${hits.slice(before).map((h) => h.path).join(' ')})`)
}
const leftovers = readdirSync(tmpdir()).filter((n) => /^voight-[0-9a-f]{8}-/.test(n))
check(leftovers.length === 0, `no session folder is left behind (${leftovers.join(', ') || 'none'})`)

engine.kill()
console.log(failures.length ? `\n${failures.length} check(s) failed` : '\nAll Windows checks passed')
process.exit(failures.length ? 1 : 0)
