import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { parseArgs, UsageError } from '../src/args.js'
import { configDir, deleteKey, readKey, readState, saveKey, writeState } from '../src/config.js'
import { contextLabel, DEFAULT_GATEWAY, gatewayUrl, parseModels, priceLabel, type Model } from '../src/gateway.js'
import { main, spawnTool, type Deps } from '../src/main.js'
import { childEnv, findTool, installCommand, majorVersion, planLaunch, TOOLS } from '../src/tools.js'
import { cmdInvocation, escapeArgument, escapeCommand, needsCmd } from '../src/winspawn.js'
import { findExecutable } from '../src/which.js'

const tmp = () => mkdtempSync(join(tmpdir(), 'voight-cli-'))

const QWEN: Model = { id: 'qwen/qwen3.8-27b', name: 'Qwen 3.8 27B', contextLength: 131072, maxOutput: 16384, inputPerM: 0.2, outputPerM: 2 }

const MODELS_BODY = {
  object: 'list',
  data: [
    {
      id: 'qwen/qwen3.8-27b',
      object: 'model',
      name: 'Qwen 3.8 27B',
      context_length: 131072,
      max_output_tokens: 16384,
      pricing: { prompt: '0.0000002', completion: '0.000002', request: '0' },
    },
  ],
}

// ── args ────────────────────────────────────────────────────────────────

test('parseArgs: no arguments and help show the help', () => {
  assert.deepEqual(parseArgs([]), { name: 'help' })
  assert.deepEqual(parseArgs(['--help']), { name: 'help' })
  assert.deepEqual(parseArgs(['-v']), { name: 'version' })
})

test('parseArgs: run with no tool opens the menu', () => {
  assert.deepEqual(parseArgs(['run']), { name: 'run', toolArgs: [] })
})

test('parseArgs: launcher flags before and after the tool, the rest goes to the tool', () => {
  assert.deepEqual(parseArgs(['run', '--model', 'm1', 'codex', 'exec', 'fix it']), { name: 'run', model: 'm1', tool: 'codex', toolArgs: ['exec', 'fix it'] })
  assert.deepEqual(parseArgs(['run', 'claude', '--url=http://127.0.0.1:4000', '--resume']), { name: 'run', tool: 'claude', url: 'http://127.0.0.1:4000', toolArgs: ['--resume'] })
  assert.deepEqual(parseArgs(['run', 'opencode', '--', '--model', 'x']), { name: 'run', tool: 'opencode', toolArgs: ['--model', 'x'] })
})

test('parseArgs: errors are usage errors', () => {
  assert.throws(() => parseArgs(['run', '--model']), UsageError)
  assert.throws(() => parseArgs(['frobnicate']), UsageError)
  assert.throws(() => parseArgs(['login', 'extra']), UsageError)
})

// ── config ──────────────────────────────────────────────────────────────

test('configDir: XDG on Linux and macOS, APPDATA on Windows', () => {
  assert.equal(configDir({}, 'linux', '/home/a'), join('/home/a', '.config', 'voight'))
  assert.equal(configDir({ XDG_CONFIG_HOME: '/x' }, 'darwin', '/Users/a'), join('/x', 'voight'))
  assert.equal(configDir({ APPDATA: 'C:\\Users\\a\\AppData\\Roaming' }, 'win32', 'C:\\Users\\a').endsWith('voight'), true)
})

test('the key file is private (0600) and VOIGHT_API_KEY wins over it', { skip: process.platform === 'win32' }, () => {
  const dir = join(tmp(), 'voight')
  assert.equal(readKey(dir, {}), null)
  saveKey(dir, 'vk_stored')
  assert.equal(statSync(join(dir, 'credentials.json')).mode & 0o777, 0o600)
  assert.equal(statSync(dir).mode & 0o777, 0o700)
  assert.deepEqual(readKey(dir, {}), { key: 'vk_stored', source: 'file' })
  assert.deepEqual(readKey(dir, { VOIGHT_API_KEY: ' vk_env ' }), { key: 'vk_env', source: 'env' })
  assert.equal(deleteKey(dir), true)
  assert.equal(readKey(dir, {}), null)
  assert.equal(deleteKey(dir), false)
})

test('state keeps the last model and ignores junk', () => {
  const dir = join(tmp(), 'voight')
  assert.deepEqual(readState(dir), {})
  writeState(dir, { lastModel: 'a' })
  writeState(dir, { updateCheckedAt: 5 })
  assert.deepEqual(readState(dir), { lastModel: 'a', updateCheckedAt: 5 })
  writeFileSync(join(dir, 'state.json'), '[1,2]')
  assert.deepEqual(readState(dir), {})
})

// ── gateway ─────────────────────────────────────────────────────────────

test('gatewayUrl: default, env, flag, trailing slashes and /v1 removed', () => {
  assert.equal(gatewayUrl({}), DEFAULT_GATEWAY)
  assert.equal(gatewayUrl({ VOIGHT_GATEWAY_URL: 'http://127.0.0.1:4000/' }), 'http://127.0.0.1:4000')
  assert.equal(gatewayUrl({ VOIGHT_GATEWAY_URL: 'http://a' }, 'https://b/v1//'), 'https://b')
})

test('parseModels: per-token prices become per-million, context and output kept', () => {
  const [m] = parseModels(MODELS_BODY)
  assert.deepEqual(m, QWEN)
  assert.equal(priceLabel(m!), '$0.20 in · $2.00 out per 1M tokens')
  assert.equal(contextLabel(m!), '131K context')
})

test('parseModels: tolerates missing fields and junk', () => {
  assert.deepEqual(parseModels(null), [])
  assert.deepEqual(parseModels({ data: [null, { id: '' }, { id: 'x' }] }), [{ id: 'x', name: 'x' }])
  assert.equal(priceLabel({ id: 'x', name: 'x' }), '')
})

// ── tools ───────────────────────────────────────────────────────────────

test('tools are listed alphabetically, none ahead of another', () => {
  const names = TOOLS.map((t) => t.name)
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b)))
  assert.equal(findTool('Claude-Code')?.id, 'claude')
  assert.equal(findTool('nope'), undefined)
})

const ctx = { base: 'https://gateway.voight.xyz', key: 'vk_test', model: QWEN, args: ['--resume'] }

test('Claude Code: gateway origin, the key as a bearer token, its own Anthropic key emptied, every alias on the model', () => {
  const plan = planLaunch('claude', ctx)
  assert.equal(plan.env.ANTHROPIC_BASE_URL, 'https://gateway.voight.xyz')
  assert.equal(plan.env.ANTHROPIC_AUTH_TOKEN, 'vk_test')
  assert.equal(plan.env.ANTHROPIC_API_KEY, '')
  for (const k of ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL']) {
    assert.equal(plan.env[k], QWEN.id, k)
  }
  assert.equal(plan.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, String(131072 - 16384))
  assert.equal(plan.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS, '16384')
  assert.deepEqual(plan.args, ['--resume'])
  const env = childEnv({ ANTHROPIC_API_KEY: 'sk-ant-real', CLAUDE_CODE_USE_BEDROCK: '1', HOME: '/h' }, plan)
  assert.equal(env.ANTHROPIC_API_KEY, '')
  assert.equal(env.CLAUDE_CODE_USE_BEDROCK, undefined)
  assert.equal(env.HOME, '/h')
})

test('Claude Code: no compact window below the 100K minimum', () => {
  const plan = planLaunch('claude', { ...ctx, model: { id: 'small', name: 'Small', contextLength: 32768, maxOutput: 4096 } })
  assert.equal(plan.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, undefined)
})

test('Codex: a one-session provider through -c overrides, the key only in the environment', () => {
  const plan = planLaunch('codex', ctx)
  assert.deepEqual(plan.args, [
    '-c', 'model_provider="voight"',
    '-c', 'model_providers.voight.name="Voight"',
    '-c', 'model_providers.voight.base_url="https://gateway.voight.xyz/v1"',
    '-c', 'model_providers.voight.env_key="VOIGHT_API_KEY"',
    '-c', 'model_providers.voight.wire_api="responses"',
    '-c', 'model="qwen/qwen3.8-27b"',
    '-c', 'model_context_window=131072',
    '--resume',
  ])
  assert.deepEqual(plan.env, { VOIGHT_API_KEY: 'vk_test' })
  assert.equal(plan.args.join(' ').includes('vk_test'), false)
})

test('OpenCode: inline config for this session, the key by reference, not in the config', () => {
  const plan = planLaunch('opencode', ctx)
  assert.equal(plan.env.VOIGHT_API_KEY, 'vk_test')
  const config = JSON.parse(plan.env.OPENCODE_CONFIG_CONTENT!)
  assert.equal(config.model, 'voight/qwen/qwen3.8-27b')
  assert.equal(config.provider.voight.options.baseURL, 'https://gateway.voight.xyz/v1')
  assert.equal(config.provider.voight.options.apiKey, '{env:VOIGHT_API_KEY}')
  assert.deepEqual(config.provider.voight.models['qwen/qwen3.8-27b'].limit, { context: 131072, output: 16384 })
  assert.equal(plan.env.OPENCODE_CONFIG_CONTENT!.includes('vk_test'), false)
})

const session = { ...ctx, sessionDir: '/tmp/voight-s1', platform: 'darwin' as const, home: '/Users/me', env: {} }

test('Aider: its own options from the environment, every model slot on the chosen one, real window and prices', () => {
  const plan = planLaunch('aider', session)
  assert.deepEqual(plan.args, ['--resume'])
  assert.equal(plan.env.AIDER_MODEL, 'openai/qwen/qwen3.8-27b')
  assert.equal(plan.env.AIDER_WEAK_MODEL, 'openai/qwen/qwen3.8-27b')
  assert.equal(plan.env.AIDER_EDITOR_MODEL, 'openai/qwen/qwen3.8-27b')
  assert.equal(plan.env.AIDER_OPENAI_API_BASE, 'https://gateway.voight.xyz/v1')
  assert.equal(plan.env.OPENAI_API_BASE, 'https://gateway.voight.xyz/v1')
  assert.equal(plan.env.AIDER_OPENAI_API_KEY, 'vk_test')
  assert.equal(plan.env.AIDER_MODEL_METADATA_FILE, '/tmp/voight-s1/aider.model.metadata.json')
  const meta = JSON.parse(plan.files!['aider.model.metadata.json']!)['openai/qwen/qwen3.8-27b']
  assert.deepEqual(meta, {
    max_input_tokens: 131072,
    litellm_provider: 'openai',
    mode: 'chat',
    max_output_tokens: 16384,
    max_tokens: 16384,
    input_cost_per_token: 0.2 / 1e6,
    output_cost_per_token: 2 / 1e6,
  })
  // An OpenAI key the user has is replaced, and an inherited OPENAI_BASE_URL (which LiteLLM prefers) is dropped.
  const env = childEnv({ OPENAI_API_KEY: 'sk-real', OPENAI_BASE_URL: 'https://elsewhere/v1', HOME: '/h' }, plan)
  assert.equal(env.OPENAI_API_KEY, 'vk_test')
  assert.equal(env.OPENAI_BASE_URL, undefined)
})

test('Aider: no metadata file when the gateway gives no window', () => {
  const plan = planLaunch('aider', { ...session, model: { id: 'm', name: 'M' } })
  assert.deepEqual(plan.files, {})
  assert.equal(plan.env.AIDER_MODEL_METADATA_FILE, undefined)
})

test('Crush: a session crushrc that runs the global one first, then Voight on both model slots; state kept apart', () => {
  const plan = planLaunch('crush', session)
  assert.deepEqual(plan.args, ['--resume'])
  assert.equal(plan.env.VOIGHT_API_KEY, 'vk_test')
  assert.equal(plan.env.CRUSH_GLOBAL_CONFIG, '/tmp/voight-s1/crush')
  assert.equal(plan.env.CRUSH_GLOBAL_DATA, '/tmp/voight-s1/crush-data')
  assert.equal(plan.env.CRUSH_CLIENT_SERVER, '0')
  const rc = plan.files!['crush/crushrc']!
  assert.match(rc, /if \[ -f '\/Users\/me\/\.config\/crush\/crushrc' \]; then\n {2}__voight_dir=\$PWD\n {2}cd '\/Users\/me\/\.config\/crush' && source \.\/crushrc\n {2}cd "\$__voight_dir"\nfi/)
  assert.match(rc, /provider add voight --type completions --name Voight --base-url 'https:\/\/gateway\.voight\.xyz\/v1' --api-key "\$VOIGHT_API_KEY"/)
  assert.match(rc, /model add 'voight\/qwen\/qwen3\.8-27b' --name 'Qwen 3\.8 27B' --context-window 131072 --default-max-tokens 16384 --price-input 0\.2 --price-output 2/)
  assert.match(rc, /model large 'voight\/qwen\/qwen3\.8-27b'\nmodel small 'voight\/qwen\/qwen3\.8-27b'/)
  // Voight comes after the user's config, so it wins the model slots.
  assert.ok(rc.indexOf('source ./crushrc') < rc.indexOf('model large'))
})

test('Crush: where the global crushrc lives, on every platform; names with quotes stay one argument', () => {
  const at = (env: Record<string, string>, platform: NodeJS.Platform) => planLaunch('crush', { ...session, env, platform, home: platform === 'win32' ? 'C:\\Users\\me' : '/home/me' }).files!['crush/crushrc']!
  assert.match(at({ XDG_CONFIG_HOME: '/xdg' }, 'linux'), /cd '\/xdg\/crush'/)
  assert.match(at({ CRUSH_GLOBAL_CONFIG: '/mine/crush' }, 'linux'), /cd '\/mine\/crush'/)
  assert.match(at({ USERPROFILE: 'C:\\Users\\me' }, 'win32'), /cd 'C:\/Users\/me\/\.config\/crush'/)
  assert.match(at({ XDG_CONFIG_HOME: 'D:\\cfg' }, 'win32'), /cd 'D:\/cfg\/crush'/)
  assert.equal(planLaunch('crush', { ...session, platform: 'win32', sessionDir: 'C:\\Temp\\voight-s1' }).env.CRUSH_GLOBAL_CONFIG, 'C:\\Temp\\voight-s1\\crush')
  const odd = planLaunch('crush', { ...session, model: { ...QWEN, name: "It's 27B" } }).files!['crush/crushrc']!
  assert.match(odd, /--name 'It'\\''s 27B'/)
})

test('Goose: its own variables from the environment (over config.yaml and the keyring), subagents on the same model', () => {
  const plan = planLaunch('goose', session)
  assert.deepEqual(plan.args, ['--resume'])
  assert.equal(plan.files, undefined)
  assert.equal(plan.env.GOOSE_PROVIDER, 'openai')
  assert.equal(plan.env.GOOSE_MODEL, 'qwen/qwen3.8-27b')
  assert.equal(plan.env.OPENAI_HOST, 'https://gateway.voight.xyz')
  assert.equal(plan.env.OPENAI_BASE_PATH, 'v1/chat/completions')
  assert.equal(plan.env.OPENAI_API_KEY, 'vk_test')
  assert.equal(plan.env.GOOSE_CONTEXT_LIMIT, '131072')
  assert.equal(plan.env.GOOSE_SUBAGENT_PROVIDER, 'openai')
  assert.equal(plan.env.GOOSE_SUBAGENT_MODEL, 'qwen/qwen3.8-27b')
  const env = childEnv({ OPENAI_API_KEY: 'sk-real', GOOSE_PROVIDER__HOST: 'https://elsewhere', OPENAI_ORGANIZATION: 'org-1', OPENAI_CUSTOM_HEADERS: 'X=1', HOME: '/h' }, plan)
  assert.equal(env.OPENAI_API_KEY, 'vk_test')
  assert.equal(env.GOOSE_PROVIDER__HOST, undefined)
  assert.equal(env.OPENAI_ORGANIZATION, undefined)
  assert.equal(env.OPENAI_CUSTOM_HEADERS, undefined)
})

/** The provider object a Pi or Oh My Pi session extension registers. */
function registered(source: string): { name: string; config: Record<string, any> } {
  const m = /pi\.registerProvider\('([^']+)', ([\s\S]*)\)\n\}\n$/.exec(source)
  assert.ok(m, source)
  return { name: m[1]!, config: JSON.parse(m[2]!) }
}

test('Pi: a session extension (-e) registers Voight, ~/.pi untouched, the key read from the environment', () => {
  const plan = planLaunch('pi', session)
  assert.deepEqual(plan.args, ['-e', '/tmp/voight-s1/voight-pi.ts', '--provider', 'voight', '--model', 'qwen/qwen3.8-27b', '--resume'])
  assert.equal(plan.env.VOIGHT_API_KEY, 'vk_test')
  const { name, config } = registered(plan.files!['voight-pi.ts']!)
  assert.equal(name, 'voight')
  assert.equal(config.baseUrl, 'https://gateway.voight.xyz/v1')
  assert.equal(config.api, 'openai-completions')
  assert.equal(config.apiKey, '$VOIGHT_API_KEY')
  assert.deepEqual(config.models, [
    { id: 'qwen/qwen3.8-27b', name: 'Qwen 3.8 27B', reasoning: false, input: ['text'], cost: { input: 0.2, output: 2, cacheRead: 0, cacheWrite: 0 }, type: 'chat', contextWindow: 131072, maxTokens: 16384 },
  ])
})

test('Oh My Pi: the same extension, every role on the model, no setup screen, no server fingerprinting', () => {
  const plan = planLaunch('omp', session)
  assert.deepEqual(plan.args, ['-e', '/tmp/voight-s1/voight-omp.ts', '--model', 'voight/qwen/qwen3.8-27b', '--resume'])
  for (const role of ['PI_SMOL_MODEL', 'PI_SLOW_MODEL', 'PI_PLAN_MODEL']) assert.equal(plan.env[role], 'voight/qwen/qwen3.8-27b', role)
  assert.equal(plan.env.OMP_SKIP_SETUP, '1')
  const { config } = registered(plan.files!['voight-omp.ts']!)
  // Oh My Pi reads a bare variable name; a declared type skips probing /live, /version, … on the gateway.
  assert.equal(config.apiKey, 'VOIGHT_API_KEY')
  assert.equal(config.type, 'openrouter')
  assert.equal(config.models[0].type, undefined)
  assert.equal(config.models[0].contextWindow, 131072)
})

test('the key is never written to a session file, by any tool', () => {
  for (const t of TOOLS) {
    const plan = planLaunch(t.id, { ...session, key: 'vk_secret_never_on_disk' })
    for (const [name, content] of Object.entries(plan.files ?? {})) assert.equal(content.includes('vk_secret_never_on_disk'), false, `${t.id}: ${name}`)
  }
})

// ── which ───────────────────────────────────────────────────────────────

test('findExecutable: finds executables on PATH, skips non-executable files', { skip: process.platform === 'win32' }, () => {
  const dir = tmp()
  writeFileSync(join(dir, 'codex'), '#!/bin/sh\n')
  chmodSync(join(dir, 'codex'), 0o755)
  writeFileSync(join(dir, 'claude'), 'not executable')
  assert.equal(findExecutable('codex', { PATH: `/nope:${dir}` }, 'linux'), join(dir, 'codex'))
  assert.equal(findExecutable('claude', { PATH: dir }, 'linux'), null)
})

// ── main, end to end with a fake gateway and a fake tool ────────────────

type Spawned = { command: string; args: string[]; env: NodeJS.ProcessEnv }

function harness(over: Partial<Deps> & { keyOk?: boolean; models?: unknown } = {}) {
  const dir = join(tmp(), 'voight')
  const out = new PassThrough()
  const err = new PassThrough()
  let stdout = ''
  let stderr = ''
  out.on('data', (c) => (stdout += c))
  err.on('data', (c) => (stderr += c))
  const spawned: Spawned[] = []
  const requests: { url: string; auth: string | null }[] = []
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const headers = new Headers(init?.headers)
    requests.push({ url, auth: headers.get('authorization') })
    if (url.endsWith('/v1/models')) return new Response(JSON.stringify(over.models ?? MODELS_BODY), { status: 200 })
    if (url.endsWith('/v1/key')) return new Response('{}', { status: over.keyOk === false ? 401 : 200 })
    return new Response('not found', { status: 404 })
  }) as typeof fetch
  const deps: Partial<Deps> = {
    env: {},
    configDir: dir,
    stdin: new PassThrough() as unknown as NodeJS.ReadStream,
    stdout: out as unknown as NodeJS.WriteStream,
    stderr: err as unknown as NodeJS.WriteStream,
    fetch: fakeFetch,
    findExecutable: (c) => `/usr/local/bin/${c}`,
    spawn: async (command, args, env) => {
      spawned.push({ command, args, env })
      return 0
    },
    login: async () => 'vk_from_browser',
    isBinary: () => false,
    platform: 'darwin',
    toolVersion: async () => null,
    ...over,
  }
  return { deps, dir, spawned, requests, out: () => stdout, err: () => stderr }
}

test('run: opens the tool with Voight for this session and remembers the model', async () => {
  const h = harness({ env: { VOIGHT_API_KEY: 'vk_env', PATH: '/bin' } })
  const code = await main(['run', 'codex', 'exec', 'hi'], h.deps)
  assert.equal(code, 0)
  assert.equal(h.spawned.length, 1)
  const call = h.spawned[0]!
  assert.equal(call.command, '/usr/local/bin/codex')
  assert.deepEqual(call.args.slice(-2), ['exec', 'hi'])
  assert.equal(call.env.VOIGHT_API_KEY, 'vk_env')
  assert.equal(call.env.PATH, '/bin')
  assert.equal(h.requests.find((r) => r.url.endsWith('/v1/key'))?.auth, 'Bearer vk_env')
  assert.equal(h.requests[0]!.url.startsWith(DEFAULT_GATEWAY), true)
  assert.equal(readState(h.dir).lastModel, 'qwen/qwen3.8-27b')
  assert.match(h.err(), /Opening Codex with Qwen 3\.8 27B on Voight/)
})

test('run: session files exist while the tool runs, only for this user, and are gone when it exits', async () => {
  for (const tool of ['aider', 'crush', 'omp', 'pi'] as const) {
    let seen: { path: string; content: string; mode: number; dirMode: number } | null = null
    const h = harness({
      env: { VOIGHT_API_KEY: 'vk_env' },
      spawn: async (_command, args, env) => {
        const path = tool === 'aider' ? env.AIDER_MODEL_METADATA_FILE! : tool === 'crush' ? join(env.CRUSH_GLOBAL_CONFIG!, 'crushrc') : args[1]!
        const sessionDir = tool === 'crush' ? dirname(dirname(path)) : dirname(path)
        seen = { path: sessionDir, content: readFileSync(path, 'utf8'), mode: statSync(path).mode & 0o777, dirMode: statSync(sessionDir).mode & 0o777 }
        return 3
      },
    })
    assert.equal(await main(['run', tool], h.deps), 3, `${tool}: the tool's exit code comes back`)
    assert.ok(seen, tool)
    const s = seen as { path: string; content: string; mode: number; dirMode: number }
    assert.ok(s.content.length > 0)
    assert.match(s.path, /voight-[0-9a-f-]{36}$/)
    if (process.platform !== 'win32') {
      assert.equal(s.mode, 0o600, tool)
      assert.equal(s.dirMode, 0o700, tool)
    }
    assert.equal(existsSync(s.path), false, `${tool}: the session folder is removed after the session`)
  }
})

test('run: the session folder is removed even when the tool fails to start', async () => {
  let path = ''
  const h = harness({
    env: { VOIGHT_API_KEY: 'vk_env' },
    spawn: async (_c, _a, env) => {
      path = env.CRUSH_GLOBAL_CONFIG!
      throw new Error('boom')
    },
  })
  await assert.rejects(main(['run', 'crush'], h.deps), /boom/)
  assert.equal(existsSync(path), false)
})

test('run: a missing tool shows its own install command and opens nothing', async () => {
  const h = harness({ env: { VOIGHT_API_KEY: 'vk' }, findExecutable: () => null })
  assert.equal(await main(['run', 'opencode'], h.deps), 1)
  assert.equal(h.spawned.length, 0)
  assert.match(h.err(), /OpenCode is not installed/)
  assert.match(h.err(), /opencode\.ai\/v2\/install/)
})

test('run: without a key and without a terminal, explains instead of hanging', async () => {
  const h = harness()
  assert.equal(await main(['run', 'claude'], h.deps), 2)
  assert.match(h.err(), /VOIGHT_API_KEY/)
  assert.equal(h.spawned.length, 0)
})

test('run: a refused VOIGHT_API_KEY stops before opening anything', async () => {
  const h = harness({ env: { VOIGHT_API_KEY: 'vk_bad' }, keyOk: false })
  assert.equal(await main(['run', 'claude'], h.deps), 2)
  assert.match(h.err(), /refused VOIGHT_API_KEY/)
  assert.equal(h.spawned.length, 0)
})

test('run: unknown tool and unknown model are clear errors', async () => {
  const h = harness({ env: { VOIGHT_API_KEY: 'vk' } })
  assert.equal(await main(['run', 'emacs'], h.deps), 2)
  assert.match(h.err(), /Unknown tool: emacs/)
  assert.equal(await main(['run', 'codex', '--model', 'gpt-9'], h.deps), 2)
  assert.match(h.err(), /Unknown model: gpt-9/)
})

test('run: --url points at another gateway', async () => {
  const h = harness({ env: { VOIGHT_API_KEY: 'vk' } })
  assert.equal(await main(['run', '--url', 'http://127.0.0.1:4000/v1', 'claude'], h.deps), 0)
  assert.equal(h.spawned[0]!.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:4000')
  assert.match(h.err(), /on http:\/\/127\.0\.0\.1:4000/)
})

test('login stores the key privately; logout removes it', async () => {
  const h = harness()
  assert.equal(await main(['login'], h.deps), 0)
  assert.deepEqual(readKey(h.dir, {}), { key: 'vk_from_browser', source: 'file' })
  assert.equal(await main(['logout'], h.deps), 0)
  assert.equal(readKey(h.dir, {}), null)
  assert.match(h.err(), /revoke it in dashboard\.voight\.xyz\/gateway\/keys/)
})

test('update through main: a Homebrew copy is pointed to brew', async () => {
  const h = harness({ isBinary: () => true, execPath: '/opt/homebrew/Cellar/voight/0.1.3/bin/voight' })
  assert.equal(await main(['update'], h.deps), 1)
  assert.match(h.err(), /brew upgrade voight/)
})

test('help and version', async () => {
  const h = harness()
  assert.equal(await main([], h.deps), 0)
  assert.match(h.out(), /voight run/)
  assert.equal(await main(['--version'], h.deps), 0)
  assert.match(h.out(), /^\d+\.\d+\.\d+$/m)
})

test('spawnTool: returns the tool exit code', { skip: process.platform === 'win32' }, async () => {
  assert.equal(await spawnTool('/bin/sh', ['-c', 'exit 3'], process.env), 3)
  const dir = tmp()
  const out = join(dir, 'env.txt')
  assert.equal(await spawnTool('/bin/sh', ['-c', `printf %s "$VOIGHT_API_KEY" > "${out}"`], { ...process.env, VOIGHT_API_KEY: 'vk_child' }), 0)
  assert.equal(readFileSync(out, 'utf8'), 'vk_child')
})

// ── Windows and tool versions ───────────────────────────────────────────

test('install commands follow the platform', () => {
  const codex = findTool('codex')!
  assert.equal(installCommand(codex, 'win32'), 'irm https://chatgpt.com/codex/install.ps1 | iex')
  assert.equal(installCommand(codex, 'linux'), 'curl -fsSL https://chatgpt.com/codex/install.sh | sh')
  for (const t of TOOLS) {
    assert.ok(t.install.unix && t.install.windows, t.id)
  }
})

test('run on Windows shows the Windows install command', async () => {
  const h = harness({ env: { VOIGHT_API_KEY: 'vk' }, findExecutable: () => null, platform: 'win32' })
  assert.equal(await main(['run', 'claude'], h.deps), 1)
  assert.match(h.err(), /irm https:\/\/claude\.ai\/install\.ps1 \| iex/)
})

test('OpenCode 2 gets --standalone (no background service outliving the session); OpenCode 1 does not', () => {
  const v2 = planLaunch('opencode', { ...ctx, args: ['run', 'hi'], toolVersion: 'opencode v2.4.5' })
  assert.deepEqual(v2.args, ['--standalone', 'run', 'hi'])
  assert.deepEqual(planLaunch('opencode', { ...ctx, args: [], toolVersion: 'opencode v2.4.5' }).args, ['--standalone'])
  assert.deepEqual(planLaunch('opencode', { ...ctx, args: ['--server', 'http://x'], toolVersion: '2.0.0' }).args, ['--server', 'http://x'])
  assert.deepEqual(planLaunch('opencode', { ...ctx, args: ['run', 'hi'], toolVersion: '1.19.6' }).args, ['run', 'hi'])
  assert.deepEqual(planLaunch('opencode', { ...ctx, args: [], toolVersion: null }).args, [])
  assert.equal(majorVersion('opencode v2.4.5'), 2)
  assert.equal(majorVersion('codex-cli 0.174.0'), 0)
  assert.equal(majorVersion('nonsense'), null)
})

test('run reads the version only of version-sensitive tools', async () => {
  const asked: string[] = []
  const h = harness({ env: { VOIGHT_API_KEY: 'vk' }, toolVersion: async (p) => (asked.push(p), 'opencode v2.4.5') })
  assert.equal(await main(['run', 'opencode', 'run', 'hi'], h.deps), 0)
  assert.equal(await main(['run', 'codex'], h.deps), 0)
  assert.deepEqual(asked, ['/usr/local/bin/opencode'])
  assert.deepEqual(h.spawned[0]!.args, ['--standalone', 'run', 'hi'])
})

test('findExecutable on Windows tries PATHEXT (codex.CMD)', () => {
  const dir = tmp()
  writeFileSync(join(dir, 'codex.CMD'), '@echo off\r\n')
  assert.equal(findExecutable('codex', { Path: dir, PATHEXT: '.COM;.EXE;.BAT;.CMD' }, 'win32'), join(dir, 'codex.CMD'))
  assert.equal(findExecutable('claude', { Path: dir }, 'win32'), null)
  // npm writes `opencode` (for Git Bash) next to `opencode.cmd`: Windows can only run the .cmd.
  writeFileSync(join(dir, 'opencode'), '#!/bin/sh\n')
  // Same case as PATHEXT: this test also runs on case-sensitive Linux (Windows itself ignores case).
  writeFileSync(join(dir, 'opencode.CMD'), '@echo off\r\n')
  assert.equal(findExecutable('opencode', { Path: dir, PATHEXT: '.EXE;.CMD' }, 'win32'), join(dir, 'opencode.CMD'))
  assert.equal(findExecutable('opencode.CMD', { Path: dir, PATHEXT: '.EXE;.CMD' }, 'win32'), join(dir, 'opencode.CMD'))
})

test('cmd.exe escaping (cross-spawn rules): quotes, spaces and metacharacters survive both parses', () => {
  assert.equal(escapeArgument('plain', false), '^"plain^"')
  assert.equal(escapeArgument('model_provider="voight"', false), '^"model_provider=\\^"voight\\^"^"')
  assert.equal(escapeArgument('a&b|c', false), '^"a^&b^|c^"')
  assert.equal(escapeArgument('trailing\\', false), '^"trailing\\\\^"')
  assert.equal(escapeArgument('%PATH%'), '^^^"^^^%PATH^^^%^^^"')
  assert.equal(escapeCommand('C:\\Program Files\\nodejs\\codex.cmd'), 'C:\\Program^ Files\\nodejs\\codex.cmd')
  assert.deepEqual(cmdInvocation('C:\\x\\codex.cmd', ['exec']).slice(0, 3), ['/d', '/s', '/c'])
  assert.equal(needsCmd('C:\\x\\codex.CMD'), true)
  assert.equal(needsCmd('C:\\x\\claude.exe'), false)
})
