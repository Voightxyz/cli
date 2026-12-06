import type { Model } from './gateway.js'

/**
 * The coding agents the launcher can open, in alphabetical order, none ahead
 * of another. Each one gets Voight for this session only: environment
 * variables and command-line overrides, never an edit to its own config.
 */

export type ToolId = 'claude' | 'codex' | 'opencode'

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
    id: 'opencode',
    name: 'OpenCode',
    command: 'opencode',
    install: { unix: 'curl -fsSL https://opencode.ai/v2/install | bash', windows: 'npm install -g @opencode/cli' },
    aliases: ['open-code'],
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
}

export type LaunchPlan = {
  args: string[]
  /** Variables set for the tool's process only. */
  env: Record<string, string>
  /** Inherited variables removed from the tool's process. */
  unset: string[]
}

/** The variable that carries the Voight key into the tool's process. */
export const KEY_VAR = 'VOIGHT_API_KEY'

export function planLaunch(tool: ToolId, ctx: LaunchContext): LaunchPlan {
  switch (tool) {
    case 'claude':
      return planClaude(ctx)
    case 'codex':
      return planCodex(ctx)
    case 'opencode':
      return planOpenCode(ctx)
  }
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
