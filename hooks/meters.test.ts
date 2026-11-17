import { expect, test, type TestBody } from 'claude-code/testing'

import { bar, cacheLine, cachePct, ctxLine, ctxOf } from './meters'

test('bar: rounds to the nearest cell and clamps', () => {
  expect(bar(0, 8)).toBe('▱▱▱▱▱▱▱▱')
  expect(bar(42, 8)).toBe('▰▰▰▱▱▱▱▱')
  expect(bar(42, 10)).toBe('▰▰▰▰▱▱▱▱▱▱')
  expect(bar(50, 4)).toBe('▰▰▱▱')
  expect(bar(100, 8)).toBe('▰▰▰▰▰▰▰▰')
  expect(bar(-5, 8)).toBe('▱▱▱▱▱▱▱▱')
  expect(bar(130, 8)).toBe('▰▰▰▰▰▰▰▰')
})

test('cache: read / all input, no dollar amount; nothing before the first turn', () => {
  expect(cacheLine(cachePct({ all: 100_000, read: 94_000 })!)).toBe('94% hit')
  expect(cacheLine(cachePct({ all: 10, read: 5 })!)).toBe('50% hit')
  expect(cachePct({ all: 0, read: 0 })).toBe(undefined)
})

test('ctx: bar, percent and used/window, no hint; nothing before the first response', () => {
  expect(ctxLine(ctxOf({ tokens: 84_000, window: 200_000, percent: 42 })!)).toBe('▰▰▰▰▱▱▱▱▱▱ 42%  84k/200k')
  expect(ctxLine(ctxOf({ tokens: 820_000, window: 1_000_000 })!)).toBe('▰▰▰▰▰▰▰▰▱▱ 82%  820k/1M')
  expect(ctxOf({ window: 200_000 })).toBe(undefined)
})

type On = Parameters<TestBody>[1]
type Rows = { kind: string; percentUsed: number; resetsAt: string }[]
const rateLimits: Rows = [{ kind: 'five_hour', percentUsed: 31, resetsAt: '2026-11-07T12:00:00Z' }]
declare const setTimeout: (fn: (...a: never[]) => void, ms: number) => unknown // the test child has it; the hooks' lib does not
const wait = () => new Promise((r) => setTimeout(r, 20))
// A session start reads the meters once; `inDesk` says whether `desk home --json` finds a desk.
type Test = Parameters<TestBody>[0]
// A main turn reads the meters again (register.ts); `meter` called directly has no engine behind it.
const read = ($: Test) => $.turn.complete({ answer: 'x', durationMs: 1, isAborted: false, turnId: 't' } as never).then(wait)
async function quotaSession($: Test, on: On, inDesk: boolean, rows: { now: Rows } = { now: rateLimits }) {
  const writes: { path: string; text: string }[] = []
  const argv: string[][] = []
  on('process.run', (_$, e) => {
    argv.push([...e.argv])
    const stdout = JSON.stringify({ home: '/desk', scratch: '/desk/scratch', suiteLines: [] }) + '\n'
    return { value: { exitCode: inDesk ? 0 : 1, stdout: inDesk ? stdout : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('fs.write', (_$, e) => { writes.push({ path: e.path, text: e.text }); return { value: undefined } })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.every', () => new Promise(() => {}))
  on('clock.now', () => ({ value: 1234 }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200_000 }, rateLimits: rows.now } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.complete', (_$, e) => ({ text: e.answer }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: false })
  await wait()
  return { writes, argv }
}

test('quota: a desk session writes the engine rows to <scratch>/quota.json', async ($, on) => {
  const { writes, argv } = await quotaSession($, on, true)
  expect(argv.map((a) => a.slice(2).join(' '))).toEqual(['home --json'])
  expect(writes.map((w) => w.path.replace(/^.*desk[\\/]scratch[\\/]/, ''))).toEqual(['quota.json']) // the engine may add a drive letter
  expect(JSON.parse(writes[0]!.text)).toEqual({ atMs: 1234, rateLimits })
})

test('quota: an unchanged reading writes once, a changed one writes again, no rows write nothing', async ($, on) => {
  const rows = { now: rateLimits }
  const { writes } = await quotaSession($, on, true, rows)
  expect(writes.length).toBe(1)
  await read($)
  await read($)
  expect(writes.length).toBe(1)
  rows.now = [{ ...rateLimits[0]!, percentUsed: 40 }]
  await read($)
  expect(writes.length).toBe(2)
  expect(JSON.parse(writes[1]!.text).rateLimits[0].percentUsed).toBe(40)
  rows.now = []
  await read($)
  expect(writes.length).toBe(2)
})

test('quota: no rate limits at session start writes nothing', async ($, on) => {
  const { writes } = await quotaSession($, on, true, { now: [] })
  expect(writes).toEqual([])
})

test('quota: outside a desk nothing is written', async ($, on) => {
  const { writes, argv } = await quotaSession($, on, false)
  expect(argv.map((a) => a.slice(2))).toEqual([['home', '--json']])
  expect(writes).toEqual([])
})
