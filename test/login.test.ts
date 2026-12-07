import assert from 'node:assert/strict'
import { request } from 'node:http'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { approvalUrl, browserLogin, computerName, LoginError } from '../src/login.js'

const KEY = `vk_${'a'.repeat(43)}`

function ctx(env: Record<string, string> = {}) {
  const out = new PassThrough()
  let text = ''
  out.on('data', (c) => (text += c))
  return { ctx: { base: 'https://gateway.voight.xyz', env, output: out as unknown as NodeJS.WriteStream }, text: () => text }
}

/** What the approval page does: a form post (or the Cancel link) to the launcher's port. */
function send(port: number, opts: { method: 'GET' | 'POST'; path: string; body?: string; host?: string; lang?: string }): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method: opts.method,
        path: opts.path,
        headers: {
          host: opts.host ?? `127.0.0.1:${port}`,
          'content-type': 'application/x-www-form-urlencoded',
          ...(opts.lang ? { 'accept-language': opts.lang } : {}),
        },
      },
      (res) => {
        let body = ''
        res.on('data', (c) => (body += c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
      },
    )
    req.on('error', reject)
    if (opts.body) req.write(opts.body)
    req.end()
  })
}

function parse(url: string) {
  const u = new URL(url)
  return { port: Number(u.searchParams.get('port')), state: u.searchParams.get('state')!, name: u.searchParams.get('name'), u }
}

test('approvalUrl points at the panel page with port, state and name', () => {
  const u = new URL(approvalUrl('https://dashboard.voight.xyz', 51234, 'st', 'My Mac'))
  assert.equal(u.origin + u.pathname, 'https://dashboard.voight.xyz/gateway/cli')
  assert.equal(u.searchParams.get('port'), '51234')
  assert.equal(u.searchParams.get('state'), 'st')
  assert.equal(u.searchParams.get('name'), 'My Mac')
})

test('computerName drops .local and odd characters', () => {
  assert.equal(computerName('Alexs-MacBook-Pro.local'), 'Alexs-MacBook-Pro')
  assert.equal(computerName('<script>'), 'script')
  assert.equal(computerName('***'), 'this computer')
})

test('the right state and key sign in; the page says so in the browser language', async () => {
  const c = ctx()
  let browser: Promise<{ status: number; body: string }> | undefined
  const key = await browserLogin(c.ctx, {
    openBrowser: async (url) => {
      const { port, state, u } = parse(url)
      assert.equal(u.hostname, 'dashboard.voight.xyz')
      browser = send(port, { method: 'POST', path: '/callback', body: new URLSearchParams({ state, key: KEY }).toString(), lang: 'es-ES,es;q=0.9' })
      return true
    },
  })
  assert.equal(key, KEY)
  const reply = await browser
  assert.equal(reply?.status, 200)
  assert.match(reply!.body, /Sesión iniciada/)
  assert.equal(reply!.body.includes(KEY), false)
  assert.match(c.text(), /Waiting for approval/)
})

test('a wrong state or a malformed key is refused, and the real answer still works', async () => {
  const c = ctx()
  const statuses: number[] = []
  let browser: Promise<void> | undefined
  const key = await browserLogin(c.ctx, {
    openBrowser: async (url) => {
      const { port, state } = parse(url)
      browser = (async () => {
        statuses.push((await send(port, { method: 'POST', path: '/callback', body: new URLSearchParams({ state: 'forged', key: KEY }).toString() })).status)
        statuses.push((await send(port, { method: 'POST', path: '/callback', body: new URLSearchParams({ state, key: 'sk-not-voight' }).toString() })).status)
        statuses.push((await send(port, { method: 'POST', path: '/callback', body: new URLSearchParams({ state, key: KEY }).toString(), host: `localhost:${port}` })).status)
        statuses.push((await send(port, { method: 'POST', path: '/other', body: '' })).status)
        statuses.push((await send(port, { method: 'POST', path: '/callback', body: new URLSearchParams({ state, key: KEY }).toString() })).status)
      })()
      return true
    },
  })
  await browser
  assert.deepEqual(statuses, [400, 400, 421, 404, 200])
  assert.equal(key, KEY)
})

test('Cancel in the browser stops the sign-in', async () => {
  const c = ctx()
  await assert.rejects(
    browserLogin(c.ctx, {
      openBrowser: async (url) => {
        const { port, state } = parse(url)
        const r = await send(port, { method: 'GET', path: `/callback?error=cancelled&state=${encodeURIComponent(state)}` })
        assert.equal(r.status, 200)
        assert.match(r.body, /Cancelled/)
        return true
      },
    }),
    (err: unknown) => err instanceof LoginError && /cancelled/.test(err.message),
  )
})

test('times out, and prints the link when no browser opens', async () => {
  const c = ctx()
  await assert.rejects(browserLogin(c.ctx, { openBrowser: async () => false, timeoutMs: 150 }), (err: unknown) => err instanceof LoginError && /timed out/.test(err.message))
  assert.match(c.text(), /Open this link to continue:\n  https:\/\/dashboard\.voight\.xyz\/gateway\/cli\?port=/)
})

test('remote sessions get a hint about VOIGHT_API_KEY; VOIGHT_DASHBOARD_URL overrides the page', async () => {
  const c = ctx({ SSH_CONNECTION: '1.2.3.4 5 6.7.8.9 22', VOIGHT_DASHBOARD_URL: 'http://localhost:3110/dashboard/' })
  let seen = ''
  await assert.rejects(
    browserLogin(c.ctx, {
      openBrowser: async (url) => {
        seen = url
        return false
      },
      timeoutMs: 150,
    }),
    LoginError,
  )
  assert.match(seen, /^http:\/\/localhost:3110\/dashboard\/gateway\/cli\?/)
  assert.match(c.text(), /remote session/)
})
