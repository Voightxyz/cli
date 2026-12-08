import { posix, win32 } from 'node:path'
import type { Model } from './gateway.js'

/**
 * The coding agents the launcher can open, in alphabetical order, none ahead
 * of another. Each one gets Voight for this session only: environment
 * variables, command-line overrides and, where a tool only reads files, a
 * file in a private folder that is deleted when the session ends. Never an
 * edit to the tool's own config, and the key is never written to a file.
 */

export type ToolId = 'aider' | 'claude' | 'codex' | 'crush' | 'goose' | 'omp' | 'opencode' | 'pi'

export type Tool = {
  id: ToolId
  name: string
  /** The executable looked up on PATH. */
  command: string
  /** The tool's own documented install commands: macOS/Linux, and Windows (PowerShell). */
  install: { unix: string; windows: string }
  aliases: string[]
}

export const TOOLS: readonly Tool[] = [
  {
    id: 'aider',
    name: 'Aider',
    command: 'aider',
    install: { unix: 'curl -LsSf https://aider.chat/install.sh | sh', windows: 'irm https://aider.chat/install.ps1 | iex' },
    aliases: ['aider-chat'],
  },
  {
    id: 'claude',
    name: 'Claude Code',
    command: 'claude',
    install: { unix: 'curl -fsSL https://claude.ai/install.sh | bash', windows: 'irm https://claude.ai/install.ps1 | iex' },
    aliases: ['claude-code', 'claudecode'],
  },
  {
    id: 'codex',
    name: 'Codex',
    command: 'codex',
    install: { unix: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh', windows: 'irm https://chatgpt.com/codex/install.ps1 | iex' },
    aliases: ['codex-cli'],
  },
  {
    id: 'crush',
    name: 'Crush',
    command: 'crush',
    install: { unix: 'npm install -g @charmland/crush', windows: 'npm install -g @charmland/crush' },
    aliases: ['crush-cli'],
  },
  {
    id: 'goose',
    name: 'Goose',
    command: 'goose',
    install: {
      unix: 'curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | CONFIGURE=false bash',
      windows: "$env:CONFIGURE='false'; irm https://raw.githubusercontent.com/aaif-goose/goose/main/download_cli.ps1 | iex",
    },
    aliases: ['goose-cli'],
  },
  {
    id: 'omp',
    name: 'Oh My Pi',
    command: 'omp',
    install: { unix: 'curl -fsSL https://omp.sh/install | sh', windows: 'irm https://omp.sh/install.ps1 | iex' },
    aliases: ['oh-my-pi', 'ohmypi'],
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    command: 'opencode',
    install: { unix: 'curl -fsSL https://opencode.ai/v2/install | bash', windows: 'npm install -g @opencode/cli' },
    aliases: ['open-code'],
  },
  {
    id: 'pi',
    name: 'Pi',
    command: 'pi',
    install: { unix: 'curl -fsSL https://pi.dev/install.sh | sh', windows: 'irm https://pi.dev/install.ps1 | iex' },
    aliases: ['pi-coding-agent'],
  },
]

export function installCommand(tool: Tool, platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? tool.install.windows : tool.install.unix
}

/** Tools whose launch depends on their version (`<tool> --version` is read first). */
export const VERSION_SENSITIVE: readonly ToolId[] = ['opencode']

export function majorVersion(text: string | null | undefined): number | null {
  const m = /(\d+)\.\d+\.\d+/.exec(text ?? '')
  return m ? Number(m[1]) : null
}

export function findTool(name: string): Tool | undefined {
  const n = name.trim().toLowerCase()
  return TOOLS.find((t) => t.id === n || t.aliases.includes(n))
}

export type LaunchContext = {
  /** Gateway origin without /v1, e.g. https://gateway.voight.xyz */
  base: string
  key: string
  model: Model
  /** Arguments for the tool itself, passed through untouched. */
  args: string[]
  /** What `<tool> --version` printed, for tools in VERSION_SENSITIVE. */
  toolVersion?: string | null
  /** A private folder for this session's files (see LaunchPlan.files). Required by the tools that use one. */
  sessionDir?: string
  /** The launcher's environment, platform and home: where the user's own tool config lives. */
  env?: Record<string, string | undefined>
  platform?: NodeJS.Platform
  home?: string
}

export type LaunchPlan = {
  args: string[]
  /** Variables set for the tool's process only. */
  env: Record<string, string>
  /** Inherited variables removed from the tool's process. */
  unset: string[]
  /** Files to write in sessionDir (relative path → content) before the tool starts; the folder is removed when it exits. Never holds the key. */
  files?: Record<string, string>
}

/** The variable that carries the Voight key into the tool's process. */
export const KEY_VAR = 'VOIGHT_API_KEY'

export function planLaunch(tool: ToolId, ctx: LaunchContext): LaunchPlan {
  switch (tool) {
    case 'aider':
      return planAider(ctx)
    case 'claude':
      return planClaude(ctx)
    case 'codex':
      return planCodex(ctx)
    case 'crush':
      return planCrush(ctx)
    case 'goose':
      return planGoose(ctx)
    case 'omp':
      return planPiFamily(ctx, 'omp')
    case 'opencode':
      return planOpenCode(ctx)
    case 'pi':
      return planPiFamily(ctx, 'pi')
  }
}

function planGoose({ base, key, model, args }: LaunchContext): LaunchPlan {
  // Goose reads its settings from the environment first, over its config.yaml and the keyring.
  const env: Record<string, string> = {
    GOOSE_PROVIDER: 'openai',
    GOOSE_MODEL: model.id,
    // The OpenAI provider pointed at the gateway: the origin, and the path it serves.
    OPENAI_HOST: base,
    OPENAI_BASE_PATH: 'v1/chat/completions',
    // Replacing it also keeps an OpenAI key the user already has from ever reaching Voight.
    OPENAI_API_KEY: key,
    // Subagents on the same model, through the gateway too.
    GOOSE_SUBAGENT_PROVIDER: 'openai',
    GOOSE_SUBAGENT_MODEL: model.id,
  }
  if (model.contextLength) env.GOOSE_CONTEXT_LIMIT = String(model.contextLength)
  // Inherited settings that would win over the ones above, or travel to Voight with each request.
  const unset = ['GOOSE_PROVIDER__TYPE', 'GOOSE_PROVIDER__HOST', 'GOOSE_PROVIDER__API_KEY', 'OPENAI_ORGANIZATION', 'OPENAI_PROJECT', 'OPENAI_CUSTOM_HEADERS']
  return { args: [...args], env, unset }
}

/**
 * Pi and Oh My Pi (a fork of Pi) take an extension for one process with -e: it registers a
 * `voight` provider, so ~/.pi and ~/.omp (settings, sessions, models.json) are left alone.
 */
function planPiFamily(ctx: LaunchContext, tool: 'pi' | 'omp'): LaunchPlan {
  const { base, key, model, args } = ctx
  const entry: Record<string, unknown> = {
    id: model.id,
    name: model.name,
    // The gateway lists no reasoning parameters: none are sent.
    reasoning: false,
    input: ['text'],
    // Per million tokens, as both tools count.
    cost: { input: model.inputPerM ?? 0, output: model.outputPerM ?? 0, cacheRead: 0, cacheWrite: 0 },
  }
  if (tool === 'pi') entry.type = 'chat'
  if (model.contextLength) entry.contextWindow = model.contextLength
  if (model.maxOutput) entry.maxTokens = model.maxOutput
  const provider = {
    name: 'Voight',
    baseUrl: `${base}/v1`,
    // Read from the environment when the provider is used: the file only names the variable.
    // Pi takes "$NAME"; Oh My Pi takes the bare variable name.
    apiKey: tool === 'pi' ? `$${KEY_VAR}` : KEY_VAR,
    api: 'openai-completions',
    models: [entry],
  }
  // Oh My Pi otherwise fingerprints an unknown server with requests to engine-specific routes
  // (/live, /version, …); the gateway speaks OpenRouter's API, so it follows those request rules.
  if (tool === 'omp') Object.assign(provider, { type: 'openrouter' })
  const source = [
    '// One Voight session. voight deletes this file when the session ends.',
    `export default function (pi: { registerProvider: (name: string, config: unknown) => void }) {`,
    `  pi.registerProvider('voight', ${JSON.stringify(provider, null, 2).replace(/\n/g, '\n  ')})`,
    '}',
    '',
  ].join('\n')
  const extension = sessionPath(ctx, `voight-${tool}.ts`)
  const ref = `voight/${model.id}`
  if (tool === 'pi') {
    return { args: ['-e', extension, '--provider', 'voight', '--model', model.id, ...args], env: { [KEY_VAR]: key }, unset: [], files: { [`voight-${tool}.ts`]: source } }
  }
  // Every Oh My Pi role on the chosen model, and no first-run setup screen: the session is already set.
  const env = { [KEY_VAR]: key, PI_SMOL_MODEL: ref, PI_SLOW_MODEL: ref, PI_PLAN_MODEL: ref, OMP_SKIP_SETUP: '1' }
  return { args: ['-e', extension, '--model', ref, ...args], env, unset: [], files: { [`voight-${tool}.ts`]: source } }
}

function sessionPath(ctx: LaunchContext, relative: string): string {
  if (!ctx.sessionDir) throw new Error('this tool needs a session folder')
  return (ctx.platform === 'win32' ? win32 : posix).join(ctx.sessionDir, relative)
}

function planAider(ctx: LaunchContext): LaunchPlan {
  const { base, key, model, args } = ctx
  // `openai/` tells Aider (through LiteLLM) to speak the OpenAI API; LiteLLM drops it and sends the model id as is.
  const name = `openai/${model.id}`
  const env: Record<string, string> = {
    // Aider's own options, read from the environment: they also win over a .env file in the project.
    AIDER_OPENAI_API_BASE: `${base}/v1`,
    AIDER_OPENAI_API_KEY: key,
    AIDER_MODEL: name,
    // Commit messages, summaries and architect edits on the same model, so nothing asks for one the gateway does not serve.
    AIDER_WEAK_MODEL: name,
    AIDER_EDITOR_MODEL: name,
    // What LiteLLM reads. Replacing them also keeps an OpenAI key the user already has from ever reaching Voight.
    OPENAI_API_BASE: `${base}/v1`,
    OPENAI_API_KEY: key,
  }
  const files: Record<string, string> = {}
  // Aider knows nothing about models outside its list: give it the real window and prices.
  if (model.contextLength) {
    const meta: Record<string, string | number> = { max_input_tokens: model.contextLength, litellm_provider: 'openai', mode: 'chat' }
    if (model.maxOutput) {
      meta.max_output_tokens = model.maxOutput
      meta.max_tokens = model.maxOutput
    }
    if (model.inputPerM !== undefined) meta.input_cost_per_token = model.inputPerM / 1e6
    if (model.outputPerM !== undefined) meta.output_cost_per_token = model.outputPerM / 1e6
    files['aider.model.metadata.json'] = JSON.stringify({ [name]: meta }, null, 2) + '\n'
    env.AIDER_MODEL_METADATA_FILE = sessionPath(ctx, 'aider.model.metadata.json')
  }
  // LiteLLM prefers OPENAI_BASE_URL over OPENAI_API_BASE: an inherited one would send the Voight key elsewhere.
  return { args: [...args], env, unset: ['OPENAI_BASE_URL', 'OPENAI_API_TYPE'], files }
}

/** Where Crush reads the user's global crushrc: CRUSH_GLOBAL_CONFIG, else XDG_CONFIG_HOME/crush, else ~/.config/crush. */
export function crushConfigDir(env: Record<string, string | undefined>, platform: NodeJS.Platform, home: string): string {
  const p = platform === 'win32' ? win32 : posix
  if (env.CRUSH_GLOBAL_CONFIG) return env.CRUSH_GLOBAL_CONFIG
  if (env.XDG_CONFIG_HOME) return p.join(env.XDG_CONFIG_HOME, 'crush')
  return p.join(platform === 'win32' ? env.USERPROFILE || home : home, '.config', 'crush')
}

function planCrush(ctx: LaunchContext): LaunchPlan {
  const { base, key, model, args } = ctx
  const platform = ctx.platform ?? process.platform
  // Crush's crushrc is Bash run by Crush's own interpreter, on Windows too, where forward slashes work.
  const path = (p: string) => (platform === 'win32' ? p.replace(/\\/g, '/') : p)
  const own = path(crushConfigDir(ctx.env ?? {}, platform, ctx.home ?? ''))
  const ref = `voight/${model.id}`
  const add = [`model add ${sh(ref)} --name ${sh(model.name)}`]
  if (model.contextLength) add.push(`--context-window ${model.contextLength}`)
  if (model.maxOutput) add.push(`--default-max-tokens ${model.maxOutput}`)
  if (model.inputPerM !== undefined) add.push(`--price-input ${model.inputPerM}`)
  if (model.outputPerM !== undefined) add.push(`--price-output ${model.outputPerM}`)
  const rc = [
    '# One Voight session. voight deletes this file when the session ends.',
    '# The global crushrc first, run from its own folder as Crush runs it, so nothing of yours is lost.',
    `if [ -f ${sh(`${own}/crushrc`)} ]; then`,
    '  __voight_dir=$PWD',
    `  cd ${sh(own)} && source ./crushrc`,
    '  cd "$__voight_dir"',
    'fi',
    // The key stays in the environment: this file only names the variable.
    `provider add voight --type completions --name Voight --base-url ${sh(`${base}/v1`)} --api-key "$${KEY_VAR}"`,
    add.join(' '),
    // Background jobs (session titles, summaries) use the small slot: the same model, through the gateway.
    `model large ${sh(ref)}`,
    `model small ${sh(ref)}`,
    '',
  ].join('\n')
  // For this session only, Crush reads its global config from the session folder (a crushrc in the project
  // still applies) and keeps its state there too. The saved model choice in the user's own state would win
  // over `model large`, and a model picked during the session must not stay behind in it.
  // CRUSH_CLIENT_SERVER=0 wins over the config: no shared background server that outlives the session or
  // was started earlier with other settings (the same reason OpenCode 2 gets --standalone).
  const env = {
    [KEY_VAR]: key,
    CRUSH_GLOBAL_CONFIG: sessionPath(ctx, 'crush'),
    CRUSH_GLOBAL_DATA: sessionPath(ctx, 'crush-data'),
    CRUSH_CLIENT_SERVER: '0',
  }
  return { args: [...args], env, unset: [], files: { 'crush/crushrc': rc } }
}

/** A Bash single-quoted string. */
function sh(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

function planClaude({ base, key, model, args }: LaunchContext): LaunchPlan {
  const env: Record<string, string> = {
    // Claude Code adds /v1/messages itself: the origin, without /v1.
    ANTHROPIC_BASE_URL: base,
    ANTHROPIC_AUTH_TOKEN: key,
    // Empty on purpose: an Anthropic key the user already has is never sent to Voight.
    ANTHROPIC_API_KEY: '',
    ANTHROPIC_MODEL: model.id,
    // Every alias and background task on the same model, so nothing asks for a model the gateway does not serve.
    ANTHROPIC_DEFAULT_OPUS_MODEL: model.id,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model.id,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: model.id,
    ANTHROPIC_SMALL_FAST_MODEL: model.id,
    CLAUDE_CODE_SUBAGENT_MODEL: model.id,
  }
  // Compact before the model's real window fills (Claude Code assumes a Claude-sized one).
  if (model.contextLength) {
    const window = model.contextLength - (model.maxOutput ?? 0)
    if (window >= 100_000) env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = String(window)
  }
  if (model.maxOutput) env.CLAUDE_CODE_MAX_OUTPUT_TOKENS = String(model.maxOutput)
  // Cloud-provider switches would send the session around the gateway.
  const unset = ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY']
  return { args: [...args], env, unset }
}

function planCodex({ base, key, model, args }: LaunchContext): LaunchPlan {
  const set = (k: string, v: string | number) => ['-c', `${k}=${typeof v === 'number' ? v : tomlString(v)}`]
  const overrides = [
    ...set('model_provider', 'voight'),
    ...set('model_providers.voight.name', 'Voight'),
    ...set('model_providers.voight.base_url', `${base}/v1`),
    ...set('model_providers.voight.env_key', KEY_VAR),
    ...set('model_providers.voight.wire_api', 'responses'),
    ...set('model', model.id),
    // Codex has no metadata for models outside its own list: give it the real window.
    ...(model.contextLength ? set('model_context_window', model.contextLength) : []),
  ]
  return { args: [...overrides, ...args], env: { [KEY_VAR]: key }, unset: [] }
}

function planOpenCode({ base, key, model, args, toolVersion }: LaunchContext): LaunchPlan {
  const limit = model.contextLength ? { limit: { context: model.contextLength, output: model.maxOutput ?? 8192 } } : {}
  const config = {
    $schema: 'https://opencode.ai/config.json',
    provider: {
      voight: {
        npm: '@ai-sdk/openai-compatible',
        name: 'Voight',
        options: { baseURL: `${base}/v1`, apiKey: `{env:${KEY_VAR}}` },
        models: { [model.id]: { name: model.name, tool_call: true, ...limit } },
      },
    },
    model: `voight/${model.id}`,
  }
  // OpenCode 2 talks to a background service that outlives the session (it would keep Voight's
  // config and key). The global --standalone runs a private server that closes with the session.
  const chosenServer = args.some((a) => a === '--standalone' || a === '--server' || a.startsWith('--server='))
  const standalone = (majorVersion(toolVersion) ?? 0) >= 2 && !chosenServer
  return { args: standalone ? ['--standalone', ...args] : [...args], env: { [KEY_VAR]: key, OPENCODE_CONFIG_CONTENT: JSON.stringify(config) }, unset: [] }
}

/** A TOML basic string. JSON string escapes are valid TOML escapes. */
function tomlString(s: string): string {
  return JSON.stringify(s)
}

/** The tool's environment: the current one, minus `unset`, plus `env`. */
export function childEnv(parent: NodeJS.ProcessEnv, plan: LaunchPlan): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...parent }
  for (const name of plan.unset) delete env[name]
  return { ...env, ...plan.env }
}
