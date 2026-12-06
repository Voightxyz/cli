import { createInterface, emitKeypressEvents } from 'node:readline'

/** Small terminal helpers with no dependencies: colors that respect NO_COLOR, and an arrow-key menu. */

export class Cancelled extends Error {
  constructor() {
    super('Cancelled')
  }
}

type Out = NodeJS.WriteStream
type In = NodeJS.ReadStream

const colorOn = (out: Out) => Boolean(out.isTTY) && !process.env.NO_COLOR && process.env.TERM !== 'dumb'
const paint = (code: string, out: Out) => (s: string) => (colorOn(out) ? `\x1b[${code}m${s}\x1b[0m` : s)

export const style = (out: Out = process.stdout) => ({
  bold: paint('1', out),
  dim: paint('2', out),
  accent: paint('36', out),
  ok: paint('32', out),
  warn: paint('33', out),
  err: paint('31', out),
})

export type Choice<T> = { label: string; hint?: string; value: T; disabled?: boolean }

export type SelectOptions = { initial?: number; input?: In; output?: Out }

/** Arrow keys (or j/k, or the item's number) and Enter. Without a terminal, a numbered list read from stdin. */
export async function select<T>(title: string, choices: Choice<T>[], opts: SelectOptions = {}): Promise<T> {
  if (choices.length === 0) throw new Error('nothing to choose from')
  const input = opts.input ?? process.stdin
  const output = opts.output ?? process.stdout
  const start = clampIndex(opts.initial ?? firstEnabled(choices), choices)
  if (!input.isTTY || typeof input.setRawMode !== 'function') return selectByNumber(title, choices, start, input, output)
  return selectByKeys(title, choices, start, input, output)
}

function firstEnabled<T>(choices: Choice<T>[]): number {
  const i = choices.findIndex((c) => !c.disabled)
  return i === -1 ? 0 : i
}

function clampIndex<T>(i: number, choices: Choice<T>[]): number {
  return i >= 0 && i < choices.length && !choices[i]!.disabled ? i : firstEnabled(choices)
}

function selectByKeys<T>(title: string, choices: Choice<T>[], start: number, input: In, output: Out): Promise<T> {
  const s = style(output)
  let index = start
  let drawn = 0

  const render = () => {
    if (drawn > 0) output.write(`\x1b[${drawn}A`)
    const width = Math.max(...choices.map((c) => c.label.length))
    const lines = [s.bold(title)]
    choices.forEach((c, i) => {
      const pointer = i === index ? s.accent('›') : ' '
      const label = c.label.padEnd(width)
      const hint = c.hint ? `  ${s.dim(c.hint)}` : ''
      const text = c.disabled ? s.dim(`${label}${c.hint ? `  ${c.hint}` : ''}`) : `${i === index ? s.accent(label) : label}${hint}`
      lines.push(`${pointer} ${text}`)
    })
    lines.push(s.dim('↑/↓ to move, Enter to choose, Esc to cancel'))
    for (const line of lines) output.write(`\x1b[2K${line}\n`)
    drawn = lines.length
  }

  const move = (step: number) => {
    let i = index
    for (let n = 0; n < choices.length; n++) {
      i = (i + step + choices.length) % choices.length
      if (!choices[i]!.disabled) break
    }
    index = i
  }

  return new Promise<T>((resolve, reject) => {
    emitKeypressEvents(input)
    const wasRaw = input.isRaw
    input.setRawMode(true)
    input.resume()
    output.write('\x1b[?25l')
    render()

    const finish = (err: Error | null) => {
      input.off('keypress', onKey)
      input.setRawMode(wasRaw)
      input.pause()
      // Collapse the menu to one line: "Title  choice".
      output.write(`\x1b[${drawn}A\x1b[0J`)
      output.write('\x1b[?25h')
      if (err) return reject(err)
      output.write(`${s.bold(title)} ${s.accent(choices[index]!.label)}\n`)
      resolve(choices[index]!.value)
    }

    const onKey = (str: string | undefined, key: { name?: string; ctrl?: boolean } = {}) => {
      if ((key.ctrl && key.name === 'c') || key.name === 'escape' || str === 'q') return finish(new Cancelled())
      if (key.name === 'up' || str === 'k') move(-1)
      else if (key.name === 'down' || str === 'j' || key.name === 'tab') move(1)
      else if (key.name === 'return' || key.name === 'enter') return finish(null)
      else if (str && /^[1-9]$/.test(str)) {
        const i = Number(str) - 1
        if (i < choices.length && !choices[i]!.disabled) index = i
      } else return
      render()
    }
    input.on('keypress', onKey)
  })
}

async function selectByNumber<T>(title: string, choices: Choice<T>[], start: number, input: In, output: Out): Promise<T> {
  output.write(`${title}\n`)
  choices.forEach((c, i) => output.write(`  ${i + 1}) ${c.label}${c.hint ? `  ${c.hint}` : ''}${c.disabled ? ' (unavailable)' : ''}\n`))
  const answer = await ask(`Choose 1-${choices.length} [${start + 1}]: `, input, output)
  if (answer === null) throw new Cancelled()
  const n = answer.trim() === '' ? start + 1 : Number(answer.trim())
  const choice = Number.isInteger(n) ? choices[n - 1] : undefined
  if (!choice || choice.disabled) throw new Error(`Not a valid choice: ${answer.trim()}`)
  return choice.value
}

/** One line from the user; null when the input ends. */
export function ask(question: string, input: In = process.stdin, output: Out = process.stdout): Promise<string | null> {
  return new Promise((resolve) => {
    const rl = createInterface({ input, output, terminal: false })
    let answered = false
    output.write(question)
    rl.once('line', (line) => {
      answered = true
      rl.close()
      resolve(line)
    })
    rl.once('close', () => {
      if (!answered) resolve(null)
    })
  })
}
