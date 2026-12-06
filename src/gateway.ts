import type { Env } from './config.js'

/** The hosted Voight Gateway. `VOIGHT_GATEWAY_URL` or `--url` point the launcher at another one (your own, for example). */
export const DEFAULT_GATEWAY = 'https://gateway.voight.xyz'

export function trimTrailingSlashes(url: string): string {
  let end = url.length
  while (end > 0 && url.charCodeAt(end - 1) === 47) end--
  return url.slice(0, end)
}

export function gatewayUrl(env: Env = process.env, flag?: string): string {
  const raw = (flag || env.VOIGHT_GATEWAY_URL || DEFAULT_GATEWAY).trim()
  const url = trimTrailingSlashes(raw)
  // Tools add /v1 themselves (or are given it below): accept either form.
  return url.endsWith('/v1') ? url.slice(0, -3) : url
}

export type Model = {
  id: string
  name: string
  contextLength?: number
  maxOutput?: number
  /** USD per million tokens. */
  inputPerM?: number
  outputPerM?: number
}

/** GET /v1/models (OpenAI shape plus OpenRouter-style per-token prices) → models. */
export function parseModels(body: unknown): Model[] {
  const data = (body as { data?: unknown })?.data
  if (!Array.isArray(data)) return []
  const models: Model[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue
    const m = raw as Record<string, unknown>
    if (typeof m.id !== 'string' || !m.id) continue
    const pricing = (m.pricing ?? {}) as Record<string, unknown>
    const model: Model = { id: m.id, name: typeof m.name === 'string' && m.name ? m.name : m.id }
    const ctx = positiveInt(m.context_length)
    const out = positiveInt(m.max_output_tokens) ?? positiveInt((m.top_provider as Record<string, unknown> | undefined)?.max_completion_tokens)
    const input = perMillion(pricing.prompt)
    const output = perMillion(pricing.completion)
    if (ctx) model.contextLength = ctx
    if (out) model.maxOutput = out
    if (input !== undefined) model.inputPerM = input
    if (output !== undefined) model.outputPerM = output
    models.push(model)
  }
  return models
}

function positiveInt(v: unknown): number | undefined {
  const n = typeof v === 'string' ? Number(v) : v
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined
}

function perMillion(v: unknown): number | undefined {
  const n = typeof v === 'string' ? Number(v) : v
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) return undefined
  // Per-token strings like "0.0000002": round away float noise.
  return Math.round(n * 1e6 * 1e6) / 1e6
}

export type Fetch = typeof fetch

const TIMEOUT_MS = 15_000

export class GatewayError extends Error {
  constructor(
    message: string,
    readonly kind: 'unreachable' | 'unauthorized' | 'bad_response',
  ) {
    super(message)
  }
}

export async function fetchModels(base: string, fetchImpl: Fetch = fetch): Promise<Model[]> {
  const res = await request(fetchImpl, `${base}/v1/models`)
  if (!res.ok) throw new GatewayError(`The gateway at ${base} answered ${res.status} to /v1/models.`, 'bad_response')
  const models = parseModels(await res.json().catch(() => null))
  if (models.length === 0) throw new GatewayError(`The gateway at ${base} lists no models.`, 'bad_response')
  return models
}

/** GET /v1/key: true when the key works, false when the gateway refuses it. */
export async function checkKey(base: string, key: string, fetchImpl: Fetch = fetch): Promise<boolean> {
  const res = await request(fetchImpl, `${base}/v1/key`, { authorization: `Bearer ${key}` })
  if (res.status === 401 || res.status === 403) return false
  // A gateway without account endpoints (a self-hosted one) answers 404: let the tool try.
  return true
}

async function request(fetchImpl: Fetch, url: string, headers: Record<string, string> = {}): Promise<Response> {
  try {
    return await fetchImpl(url, { headers: { accept: 'application/json', ...headers }, signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch {
    throw new GatewayError(`Could not reach the gateway at ${new URL(url).origin}. Check your connection.`, 'unreachable')
  }
}

/** "$0.20 / $2.00 per M" style label; empty when the gateway gave no price. */
export function priceLabel(m: Model): string {
  if (m.inputPerM === undefined || m.outputPerM === undefined) return ''
  return `${usd(m.inputPerM)} in · ${usd(m.outputPerM)} out per 1M tokens`
}

export function contextLabel(m: Model): string {
  if (!m.contextLength) return ''
  const k = m.contextLength / 1000
  return k >= 1000 ? `${trim(k / 1000)}M context` : `${Math.round(k)}K context`
}

function usd(n: number): string {
  if (n === 0) return '$0'
  return n >= 0.01 ? `$${n.toFixed(2)}` : `$${Number(n.toPrecision(2))}`
}

function trim(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1)
}
