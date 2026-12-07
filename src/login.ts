import { execFile } from 'node:child_process'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { hostname } from 'node:os'
import type { AddressInfo } from 'node:net'
import type { Env } from './config.js'
import { trimTrailingSlashes } from './gateway.js'
import { style } from './ui.js'

/**
 * Browser sign-in, with no key to copy:
 *
 *   1. The launcher listens on 127.0.0.1 (a random port) and opens
 *      dashboard.voight.xyz/gateway/cli?port=…&state=…&name=…
 *   2. You approve there, signed in to your Voight account. The page creates
 *      a key for this computer and posts it straight back to the port above
 *      (a top-level form post: the key is never shown, never in a URL).
 *   3. The launcher checks the one-time `state`, keeps the key and closes the port.
 *
 * Only 127.0.0.1 is listened on, one answer is accepted, and the port closes
 * after it or after 5 minutes.
 */

export const DEFAULT_DASHBOARD = 'https://dashboard.voight.xyz'
const TIMEOUT_MS = 5 * 60_000
const MAX_BODY = 8 * 1024

export type LoginContext = {
  base: string
  env: Env
  output: NodeJS.WriteStream
}

export type LoginOptions = {
  /** Opens the URL in a browser; returns false when it could not. */
  openBrowser?: (url: string) => Promise<boolean>
  timeoutMs?: number
  /** Called with the approval URL once the port is listening (tests). */
  onUrl?: (url: string) => void
}

export class LoginError extends Error {}

export function approvalUrl(dashboard: string, port: number, state: string, name: string): string {
  // Appended, not resolved: a dashboard under a path (local dev: /dashboard) keeps it.
  const url = new URL(`${trimTrailingSlashes(dashboard)}/gateway/cli`)
  url.searchParams.set('port', String(port))
  url.searchParams.set('state', state)
  url.searchParams.set('name', name)
  return url.toString()
}

/** "Alexs-MacBook-Pro.local" → "Alexs-MacBook-Pro": shown on the approval page and in the key's name. */
export function computerName(raw: string = hostname()): string {
  const name = raw.replace(/\.(local|lan|home|localdomain)$/i, '').replace(/[^\w .\-]/g, '').trim().slice(0, 48)
  return name || 'this computer'
}

export async function browserLogin(ctx: LoginContext, opts: LoginOptions = {}): Promise<string> {
  const s = style(ctx.output)
  const state = randomBytes(24).toString('base64url')
  const dashboard = trimTrailingSlashes(ctx.env.VOIGHT_DASHBOARD_URL || DEFAULT_DASHBOARD)
  const open = opts.openBrowser ?? openInBrowser

  return new Promise<string>((resolve, reject) => {
    let settled = false
    let port = 0
    const server = createServer((req, res) => {
      handle(req, res).catch(() => reply(res, 500, page('error', req)))
    })

    const finish = (err: Error | null, key?: string) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      // Let the success page reach the browser before the port closes.
      setTimeout(() => server.close(), 200).unref()
      if (err) reject(err)
      else resolve(key!)
    }

    const handle = async (req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      // Only this exact host: refuses requests that reach the port through another name (DNS rebinding).
      if (req.headers.host !== `127.0.0.1:${port}`) return reply(res, 421, 'Misdirected request')
      if (url.pathname !== '/callback') return reply(res, 404, 'Not found')
      if (settled) return reply(res, 410, page('used', req))

      if (req.method === 'GET') {
        // The page's Cancel button.
        if (!sameState(url.searchParams.get('state'), state)) return reply(res, 400, page('error', req))
        reply(res, 200, page('cancelled', req))
        return finish(new LoginError('Sign-in was cancelled in the browser.'))
      }
      if (req.method !== 'POST') return reply(res, 405, 'Method not allowed')

      const form = new URLSearchParams(await readBody(req))
      if (!sameState(form.get('state'), state)) return reply(res, 400, page('error', req))
      const key = (form.get('key') ?? '').trim()
      if (!/^vk_[A-Za-z0-9_\-]{16,200}$/.test(key)) return reply(res, 400, page('error', req))
      reply(res, 200, page('ok', req))
      finish(null, key)
    }

    const timer = setTimeout(() => finish(new LoginError('Sign-in timed out after 5 minutes. Run "voight login" to try again.')), opts.timeoutMs ?? TIMEOUT_MS)
    timer.unref()

    server.on('error', (err) => finish(new LoginError(`Could not start the sign-in listener: ${err.message}`)))
    server.listen(0, '127.0.0.1', async () => {
      port = (server.address() as AddressInfo).port
      const url = approvalUrl(dashboard, port, state, computerName())
      opts.onUrl?.(url)
      ctx.output.write(`${s.bold('Sign in to Voight')} in your browser to connect this computer.\n`)
      const opened = await open(url).catch(() => false)
      ctx.output.write(opened ? `${s.dim(`If it did not open, visit:\n  ${url}`)}\n` : `Open this link to continue:\n  ${url}\n`)
      if (ctx.env.SSH_CONNECTION || ctx.env.SSH_TTY) {
        ctx.output.write(`${s.warn('This looks like a remote session.')} The link only works in a browser on this same machine. Otherwise, press Ctrl+C and set VOIGHT_API_KEY to a key from dashboard.voight.xyz/gateway/keys.\n`)
      }
      ctx.output.write(`${s.dim('Waiting for approval…')}\n`)
    })
  })
}

function sameState(got: string | null, want: string): boolean {
  if (!got) return false
  const a = Buffer.from(got)
  const b = Buffer.from(want)
  return a.length === b.length && timingSafeEqual(a, b)
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > MAX_BODY) {
        reject(new Error('body too large'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function reply(res: ServerResponse, status: number, body: string): void {
  const html = body.startsWith('<!doctype')
  res.writeHead(status, {
    'content-type': html ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
  })
  res.end(body)
}

type PageKind = 'ok' | 'cancelled' | 'error' | 'used'

const PAGES: Record<'en' | 'es' | 'zh', Record<PageKind, [string, string]>> = {
  en: {
    ok: ['Signed in', 'This computer is connected to Voight. You can close this tab and go back to your terminal.'],
    cancelled: ['Cancelled', 'Nothing was connected. You can close this tab.'],
    error: ['Something went wrong', 'Run voight login in your terminal to try again.'],
    used: ['Already done', 'This sign-in link was already used. You can close this tab.'],
  },
  es: {
    ok: ['Sesión iniciada', 'Este ordenador ya está conectado a Voight. Puedes cerrar esta pestaña y volver a tu terminal.'],
    cancelled: ['Cancelado', 'No se conectó nada. Puedes cerrar esta pestaña.'],
    error: ['Algo salió mal', 'Ejecuta voight login en tu terminal para intentarlo de nuevo.'],
    used: ['Ya está hecho', 'Este enlace de inicio de sesión ya se usó. Puedes cerrar esta pestaña.'],
  },
  zh: {
    ok: ['已登录', '这台电脑已连接到 Voight。你可以关闭此标签页并回到终端。'],
    cancelled: ['已取消', '没有连接任何内容。你可以关闭此标签页。'],
    error: ['出了点问题', '请在终端运行 voight login 重试。'],
    used: ['已完成', '此登录链接已被使用。你可以关闭此标签页。'],
  },
}

function page(kind: PageKind, req: IncomingMessage): string {
  const accept = String(req.headers['accept-language'] ?? '').toLowerCase()
  const lang = accept.startsWith('es') ? 'es' : accept.startsWith('zh') ? 'zh' : 'en'
  const [title, text] = PAGES[lang][kind]
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Voight · ${title}</title>
<style>:root{color-scheme:light dark;--bg:#f6f6f4;--fg:#111;--mut:#5c5c58;--line:#e2e2de}@media(prefers-color-scheme:dark){:root{--bg:#0b0b0c;--fg:#f2f2f0;--mut:#9a9a96;--line:#26262a}}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--fg);font:15px/1.55 Geist,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;padding:24px}
main{max-width:420px;border:1px solid var(--line);border-radius:18px;padding:32px 30px;text-align:center}h1{font-size:22px;letter-spacing:-.02em;margin:0 0 8px}p{color:var(--mut);margin:0}</style></head>
<body><main><h1>${title}</h1><p>${text}</p></main></body></html>`
}

/** Best effort: macOS `open`, Windows' URL handler, `xdg-open` elsewhere. Never through a shell. */
export function openInBrowser(url: string): Promise<boolean> {
  const [cmd, args] =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
        : ['xdg-open', [url]]
  return new Promise((resolve) => {
    try {
      const child = execFile(cmd, args, { timeout: 10_000 }, (err) => resolve(!err))
      child.on('error', () => resolve(false))
    } catch {
      resolve(false)
    }
  })
}
