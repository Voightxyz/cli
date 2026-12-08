import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { constants, homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { parseArgs, UsageError, type Command } from './args.js'
import { configDir, deleteKey, readKey, readState, saveKey, writeState, type Env } from './config.js'
import { checkKey, contextLabel, DEFAULT_GATEWAY, fetchModels, gatewayUrl, GatewayError, priceLabel, type Fetch, type Model } from './gateway.js'
import { browserLogin, type LoginContext } from './login.js'
import { childEnv, findTool, installCommand, planLaunch, TOOLS, VERSION_SENSITIVE, type Tool } from './tools.js'
import { Cancelled, select, style, type Choice } from './ui.js'
import { checkForUpdate, isInstalledBinary, selfUpdate, updateCommand } from './update.js'
import { VERSION } from './version.js'
import { findExecutable } from './which.js'
import { cmdInvocation, needsCmd } from './winspawn.js'

export type Deps = {
  env: Env
  configDir: string
  stdin: NodeJS.ReadStream
  stdout: NodeJS.WriteStream
  stderr: NodeJS.WriteStream
  fetch: Fetch
  findExecutable: (command: string) => string | null
  spawn: (command: string, args: string[], env: NodeJS.ProcessEnv) => Promise<number>
  login: (ctx: LoginContext) => Promise<string>
  /** True when running as the installed binary (update checks only make sense there). */
  isBinary: () => boolean
  now: () => number
  platform: NodeJS.Platform
  /** What `<tool> --version` prints, or null. */
  toolVersion: (path: string) => Promise<string | null>
  /** This binary's path (Homebrew installs are updated with brew). */
  execPath: string
}

export function defaultDeps(): Deps {
  return {
    env: process.env,
    configDir: configDir(),
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: process.stderr,
    fetch,
    findExecutable: (command) => findExecutable(command),
    spawn: spawnTool,
    login: browserLogin,
    isBinary: isInstalledBinary,
    now: Date.now,
    platform: process.platform,
    toolVersion: readToolVersion,
    execPath: process.execPath,
  }
}

export async function main(argv: string[], deps: Partial<Deps> = {}): Promise<number> {
  const d: Deps = { ...defaultDeps(), ...deps }
  const s = style(d.stderr)
  if (d.platform === 'win32' && d.isBinary()) cleanUpOldBinary()
  try {
    const cmd = parseArgs(argv)
    switch (cmd.name) {
      case 'help':
        d.stdout.write(HELP)
        return 0
      case 'version':
        d.stdout.write(`${VERSION}\n`)
        return 0
      case 'login':
        await signIn(d, gatewayUrl(d.env, cmd.url))
        return 0
      case 'logout':
        return logout(d)
      case 'update':
        return await selfUpdate({ env: d.env, fetch: d.fetch, out: d.stderr, version: VERSION, isBinary: d.isBinary(), platform: d.platform, execPath: d.execPath })
      case 'run':
        return await run(cmd, d)
    }
  } catch (err) {
    if (err instanceof Cancelled) {
      d.stderr.write(`${s.dim('Cancelled.')}\n`)
      return 130
    }
    if (err instanceof UsageError || err instanceof GatewayError) {
      d.stderr.write(`${s.err('voight:')} ${err.message}\n`)
      return err instanceof UsageError ? 2 : 1
    }
    throw err
  }
}

const interactive = (d: Deps) => Boolean(d.stdin.isTTY && d.stdout.isTTY)

async function run(cmd: Extract<Command, { name: 'run' }>, d: Deps): Promise<number> {
  const s = style(d.stderr)
  const base = gatewayUrl(d.env, cmd.url)

  // 1. The key: this computer's, VOIGHT_API_KEY, or a browser sign-in now.
  let key = readKey(d.configDir, d.env)
  if (!key) {
    if (!interactive(d)) throw new UsageError('No Voight key. Run "voight login", or set VOIGHT_API_KEY to a key from dashboard.voight.xyz/gateway/keys.')
    key = { key: await signIn(d, base), source: 'file' }
  }

  // 2. The tool.
  const tool = cmd.tool ? knownTool(cmd.tool) : await chooseTool(d)
  const path = d.findExecutable(tool.command)
  if (!path) {
    d.stderr.write(`${s.warn(`${tool.name} is not installed.`)} Install it with:\n\n  ${installCommand(tool, d.platform)}\n\nThen run ${s.bold(`voight run ${tool.id}`)} again.\n`)
    return 1
  }

  // 3. The models, whether the key still works, and (once a day) whether a newer voight exists: in parallel.
  const state = readState(d.configDir)
  const [models, keyWorks, update] = await Promise.all([
    fetchModels(base, d.fetch),
    checkKey(base, key.key, d.fetch),
    checkForUpdate({ version: VERSION, lastCheck: state.updateCheckedAt, known: state.latestVersion, now: d.now(), fetch: d.fetch, enabled: d.isBinary() }).catch(() => ({ newer: null })),
  ])
  if ('checkedAt' in update && update.checkedAt) writeState(d.configDir, { updateCheckedAt: update.checkedAt, latestVersion: update.latest })
  if (!keyWorks) {
    if (key.source === 'env') throw new UsageError('The gateway refused VOIGHT_API_KEY. Check the key in dashboard.voight.xyz/gateway/keys.')
    if (!interactive(d)) throw new UsageError('This computer\'s Voight key no longer works. Run "voight login".')
    d.stderr.write(`${s.warn('This computer\'s Voight key no longer works.')} Signing in again.\n`)
    key = { key: await signIn(d, base), source: 'file' }
  }

  // 4. The model.
  const model = await chooseModel(d, models, cmd.model)
  writeState(d.configDir, { lastModel: model.id })

  // 5. Open the tool, with Voight for this session only.
  const toolVersion = VERSION_SENSITIVE.includes(tool.id) ? await d.toolVersion(path) : null
  const sessionDir = join(tmpdir(), `voight-${randomUUID()}`)
  const plan = planLaunch(tool.id, { base, key: key.key, model, args: cmd.toolArgs, toolVersion, sessionDir, env: d.env, platform: d.platform, home: homedir() })
  if (update.newer) d.stderr.write(`${s.dim(`voight ${update.newer} is available: run ${updateCommand(d.execPath)}`)}\n`)
  const where = base === DEFAULT_GATEWAY ? 'Voight' : base
  d.stderr.write(`${s.dim(`Opening ${tool.name} with ${model.name} on ${where}`)}\n`)
  const files = Object.entries(plan.files ?? {})
  if (files.length === 0) return d.spawn(path, plan.args, childEnv(d.env as NodeJS.ProcessEnv, plan))
  writeSessionFiles(sessionDir, files)
  try {
    return await d.spawn(path, plan.args, childEnv(d.env as NodeJS.ProcessEnv, plan))
  } finally {
    rmSync(sessionDir, { recursive: true, force: true })
  }
}

/** The session folder is new (mkdir fails if it exists) and only this user can read it. */
function writeSessionFiles(dir: string, files: [string, string][]): void {
  mkdirSync(dir, { mode: 0o700 })
  for (const [name, content] of files) {
    const target = join(dir, name)
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
    writeFileSync(target, content, { mode: 0o600 })
  }
}

function knownTool(name: string): Tool {
  const tool = findTool(name)
  if (!tool) throw new UsageError(`Unknown tool: ${name}. Available: ${TOOLS.map((t) => t.id).join(', ')}.`)
  return tool
}

async function chooseTool(d: Deps): Promise<Tool> {
  if (!interactive(d)) throw new UsageError(`Name the tool: voight run <${TOOLS.map((t) => t.id).join('|')}>`)
  const installed = TOOLS.map((t) => d.findExecutable(t.command) !== null)
  const choices: Choice<Tool>[] = TOOLS.map((t, i) => ({ label: t.name, hint: installed[i] ? 'installed' : 'not installed', value: t }))
  const initial = Math.max(0, installed.indexOf(true))
  return select('Tool', choices, { initial, input: d.stdin, output: d.stderr })
}

async function chooseModel(d: Deps, models: Model[], wanted?: string): Promise<Model> {
  const s = style(d.stderr)
  if (wanted) {
    const model = models.find((m) => m.id === wanted)
    if (!model) throw new UsageError(`Unknown model: ${wanted}. Available: ${models.map((m) => m.id).join(', ')}.`)
    return model
  }
  if (models.length === 1 || !interactive(d)) {
    const model = models.find((m) => m.id === readState(d.configDir).lastModel) ?? models[0]!
    d.stderr.write(`${s.bold('Model')} ${s.accent(model.name)}\n`)
    return model
  }
  const last = models.findIndex((m) => m.id === readState(d.configDir).lastModel)
  const choices: Choice<Model>[] = models.map((m) => ({ label: m.name, hint: [priceLabel(m), contextLabel(m)].filter(Boolean).join(' · '), value: m }))
  return select('Model', choices, { initial: last === -1 ? 0 : last, input: d.stdin, output: d.stderr })
}

async function signIn(d: Deps, base: string): Promise<string> {
  const key = await d.login({ base, env: d.env, output: d.stderr })
  saveKey(d.configDir, key)
  d.stderr.write(`${style(d.stderr).ok('Signed in.')} This computer now has its own key.\n`)
  return key
}

function logout(d: Deps): number {
  const s = style(d.stderr)
  const removed = deleteKey(d.configDir)
  if (!removed) {
    d.stderr.write('This computer has no stored key.\n')
    return 0
  }
  d.stderr.write(`${s.ok('Signed out.')} The key is gone from this computer. To disable it everywhere, revoke it in dashboard.voight.xyz/gateway/keys.\n`)
  return 0
}

/** Runs the tool in this terminal and returns its exit code. Ctrl+C belongs to the tool. */
export function spawnTool(command: string, args: string[], env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise((resolve) => {
    // Windows: npm installs tools as .cmd shims, which only cmd.exe runs (arguments escaped for it).
    const child =
      process.platform === 'win32' && needsCmd(command)
        ? spawn(env.ComSpec || env.COMSPEC || 'cmd.exe', cmdInvocation(command, args), { stdio: 'inherit', env, windowsVerbatimArguments: true })
        : spawn(command, args, { stdio: 'inherit', env })
    const ignore = () => {}
    const forward = () => child.kill('SIGTERM')
    process.on('SIGINT', ignore)
    process.on('SIGTERM', forward)
    const done = (code: number) => {
      process.off('SIGINT', ignore)
      process.off('SIGTERM', forward)
      resolve(code)
    }
    child.on('error', (err) => {
      process.stderr.write(`voight: could not start ${command}: ${err.message}\n`)
      done(127)
    })
    child.on('exit', (code, signal) => done(code ?? (signal ? 128 + (constants.signals[signal] ?? 1) : 1)))
  })
}

/** `<tool> --version`, run the same way the tool will be (through cmd.exe for a .cmd shim). */
export function readToolVersion(path: string): Promise<string | null> {
  return new Promise((resolve) => {
    const [cmd, args, opts] =
      process.platform === 'win32' && needsCmd(path)
        ? [process.env.ComSpec || 'cmd.exe', cmdInvocation(path, ['--version']), { windowsVerbatimArguments: true }]
        : [path, ['--version'], {}]
    try {
      execFile(cmd, args, { timeout: 10_000, ...opts }, (err, stdout) => resolve(err ? null : String(stdout).trim() || null))
    } catch {
      resolve(null)
    }
  })
}

/** After a Windows update the previous binary is left as voight.exe.old (a running .exe cannot be replaced): remove it. */
function cleanUpOldBinary(): void {
  try {
    rmSync(`${process.execPath}.old`, { force: true })
  } catch {
    // Still in use by another voight window: next time.
  }
}

const HELP = `voight: open the coding agent you already use, connected to Voight.

Usage
  voight run              choose a tool and a model, then open it
  voight run <tool>       open a tool directly: ${TOOLS.map((t) => t.id).join(', ')}
  voight login            sign in with your Voight account
  voight logout           remove this computer's key
  voight update           install the latest version
  voight --version

Options for run
  --model <id>            skip the model menu
  --url <gateway>         use another Voight Gateway (default ${DEFAULT_GATEWAY})

Anything after the tool name goes to the tool:
  voight run codex exec "fix the failing test"

Nothing is written to the tools' own settings: Voight applies to that session only.
On a server without a browser, set VOIGHT_API_KEY to a key from dashboard.voight.xyz/gateway/keys.
`
