import { expect, test } from 'claude-code/testing'

import { mentions, parse } from './mergeguard.mjs'
import { CASES, EXPANSIONS } from './mergeguard.cases.mjs'
import { suiteDenial } from './suiteguard.mjs'

const done = (stdout: string, exitCode = 0, stderr = '') => ({ value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false } })
const SUITE_LINES = ['npm test']
const HOME = JSON.stringify({ home: '/desk', scratch: null, suiteLines: SUITE_LINES })
const DENY = JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'refused, see desk wt merge' } })

test('every command the guard would refuse passes the word test, so the hook starts the script', () => {
  for (const [command, , blocked] of CASES) if (blocked) expect([command, mentions(command)]).toEqual([command, true])
  for (const [command, , , shell] of CASES) if (parse(command, shell).length) expect([command, mentions(command)]).toEqual([command, true])
})

test('every command the script refuses parses to a push or merge, so the hook gate keeps it', () => {
  for (const [command, , blocked, shell] of CASES) if (blocked) expect([command, parse(command, shell).length > 0]).toEqual([command, true])
})

test('expansion: a push beside a ${...} the reader cannot place is unreadable, whatever its refspec; a plain one reads as a push', () => {
  for (const e of EXPANSIONS) for (const c of [`echo ${e}; git push origin agent/x`, `git push origin agent/x; echo ${e}`]) expect([c, parse(c, 'Bash')[0]?.kind]).toEqual([c, 'unreadable'])
  for (const e of ['${HOME}', '${x:-word}', '${#x}', '${x:-"none"}']) expect([e, parse(`echo ${e}; git push origin agent/x`, 'Bash').map((o) => o.kind)]).toEqual([e, ['push']])
  expect(parse('${a b} = git push origin agent/x', 'PowerShell').map((o) => o.kind)).toEqual(['push'])
})

test('both shell tools ask the script from the session root with the tool directory, and deny what it denies', async ($, on) => {
  const asked: { argv: readonly string[]; cwd?: string; stdin?: string }[] = []
  on('process.run', (_, e) => {
    if (!e.argv.some((a) => a.endsWith('merge-guard.mjs'))) return done('/desk')
    asked.push({ argv: e.argv, cwd: e.init?.cwd, stdin: e.init?.stdin })
    return done(DENY)
  })
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: '/worktree' }))
  on('session.root', () => ({ value: '/desk' }))
  on('tool.call', () => ({ result: 'ran' }) as never)
  await $.session.start({ cwd: '/desk', surface: 'terminal', isInteractive: false })
  for (const tool of ['Bash', 'PowerShell', 'Monitor']) {
    const r = await $.tool.call({ tool, command: 'git push origin main' } as never)
    expect('deny' in r && r.deny).toBe('refused, see desk wt merge')
    const last = asked.at(-1)!
    expect(last.cwd).toBe('/desk')
    expect(JSON.parse(last.stdin!)).toEqual({ cwd: '/worktree', tool_name: tool === 'Monitor' ? 'Bash' : tool, tool_input: { command: 'git push origin main' } })
  }
})

test('a command without push or merge never starts the script', async ($, on) => {
  let scripts = 0
  on('process.run', (_, e) => { if (e.argv.some((a) => a.endsWith('merge-guard.mjs'))) scripts++; return done('/desk') })
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: 'ran' }) as never)
  await $.session.start({ cwd: '/desk', surface: 'terminal', isInteractive: false })
  for (const tool of ['Bash', 'PowerShell', 'Monitor']) {
    const r = await $.tool.call({ tool, command: 'git status' } as never)
    expect('deny' in r).toBe(false)
  }
  expect(scripts).toBe(0)
})

// A script that fails, times out or answers nonsense allows the command and logs one line per session; an allow logs nothing.
const ANSWERS: [string, () => ReturnType<typeof done>, string[]][] = [
  ['exits 1', () => done('', 1, 'boom\nat x'), ['merge guard failed open', 'boom']],
  ['answers nonsense', () => done('not json'), ['merge guard failed open']],
  ['times out', () => { throw new Error('timed out') }, ['merge guard failed open']], // the run rejects; the engine's message is its own
  ['answers {}', () => done('{}'), []],
  ['answers nothing', () => done(''), []],
]
for (const [name, answer, line] of ANSWERS) {
  test(`a script that ${name} allows the command and logs ${line.length ? 'one line' : 'nothing'}`, async ($, on) => {
    const logs: string[] = []
    let asked = 0
    on('process.run', (_, e) => (e.argv.some((a) => a.endsWith('merge-guard.mjs')) ? (asked++, answer()) : done('/desk')))
    on('ui.log', (_, e) => { logs.push(e.text); return { value: undefined } })
    on('clock.every', () => ({ value: undefined }))
    on('clock.now', () => ({ value: 0 }))
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('session.cwd', () => ({ value: '/worktree' }))
    on('session.root', () => ({ value: '/desk' }))
    on('tool.call', () => ({ result: 'ran' }) as never)
    await $.session.start({ cwd: '/desk', surface: 'terminal', isInteractive: false })
    for (let i = 0; i < 2; i++) {
      const r = await $.tool.call({ tool: 'PowerShell', command: 'git push origin main' } as never)
      expect('deny' in r).toBe(false)
    }
    expect(asked).toBe(2)
    expect(logs.length).toBe(line.length ? 1 : 0)
    for (const part of line) expect(logs[0]).toContain(part)
    if (line.length) expect(logs[0]).not.toContain('\n')
  })
}

test('a failed merge guard does not stop the suite guard: push plus whole suite is denied with the suite reason', async ($, on) => {
  const logs: string[] = []
  on('process.run', (_, e) => (e.argv.some((a) => a.endsWith('merge-guard.mjs')) ? done('', 1, 'boom') : done(HOME)))
  on('ui.log', (_, e) => { logs.push(e.text); return { value: undefined } })
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: '/worktree' }))
  on('session.root', () => ({ value: '/desk' }))
  on('tool.call', () => ({ result: 'ran' }) as never)
  await $.session.start({ cwd: '/desk', surface: 'terminal', isInteractive: false })
  const r = await $.tool.call({ tool: 'Bash', command: 'git push origin main; npm test' } as never)
  expect('deny' in r && r.deny).toBe(suiteDenial('npm test', 'Bash', SUITE_LINES))
  expect(logs.length).toBe(1)
  expect(logs[0]).toContain('merge guard failed open')
  expect(logs[0]).toContain('boom')
})

test('a log line that cannot be written does not stop a later guard from refusing', async ($, on) => {
  let asked = 0
  on('process.run', (_, e) => (e.argv.some((a) => a.endsWith('merge-guard.mjs')) ? (asked++, done('', 1, 'boom')) : done(HOME)))
  on('ui.log', () => { throw new Error('no log') })
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: '/worktree' }))
  on('session.root', () => ({ value: '/desk' }))
  on('tool.call', () => ({ result: 'ran' }) as never)
  await $.session.start({ cwd: '/desk', surface: 'terminal', isInteractive: false })
  const r = await $.tool.call({ tool: 'Bash', command: 'git push origin main; npm test' } as never)
  expect('deny' in r && r.deny).toBe(suiteDenial('npm test', 'Bash', SUITE_LINES))
  expect(asked).toBe(1)
})

test('outside a desk the guard does nothing and starts no script', async ($, on) => {
  let scripts = 0
  on('process.run', (_, e) => { if (e.argv.some((a) => a.endsWith('merge-guard.mjs'))) scripts++; return done('', 1) })
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: 'ran' }) as never)
  await $.session.start({ cwd: '/elsewhere', surface: 'terminal', isInteractive: false })
  const r = await $.tool.call({ tool: 'Bash', command: 'git push origin main' } as never)
  expect('deny' in r).toBe(false)
  expect(scripts).toBe(0)
})

test('a Monitor call with no command is not denied and does not throw', async ($, on) => {
  on('process.run', () => done('/desk'))
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: 'ran' }) as never)
  await $.session.start({ cwd: '/desk', surface: 'terminal', isInteractive: false })
  const r = await $.tool.call({ tool: 'Monitor', ws: 'ws://x' } as never)
  expect('deny' in r).toBe(false)
})
