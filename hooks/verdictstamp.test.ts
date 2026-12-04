import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'

import { markers, names, RANK, rankOf, UNSEEN_MERGE } from './verdictstamp.mjs'

const POST = 'desk board post verdict s "MERGE @abcdef1 by opus/high"'
const ID = '0123456789abcdef'
const AGENTS = [
  { id: 'r1', type: 'reviewer', description: 'review', status: 'running' },
  { id: 'v1', type: 'agent-desk:verifier', description: 'verify, nested under a lead', status: 'running' },
  { id: 'l1', type: 'agent-desk:lead', description: 'lead', status: 'running' },
  { id: 'lr1', type: 'agent-desk:lens-reviewer', description: 'one lens', status: 'running' },
  { id: 'x1', type: 'odd type!', description: 'odd', status: 'running' },
]
type Child = { argv: readonly string[], cwd?: string, env?: Record<string, string> }
type Opts = { env?: Record<string, string | undefined>, out?: (command: string) => unknown, exitCode?: number, ticking?: { ranAt: number[] } }
const shell = (stdout: string) => ({ result: { stdout, stderr: '', interrupted: false } })

// The test's own tool.call sits beneath the plugin: it sees the command as it runs. A post prints the CLI's marker.
function engine(on: On, o: Opts = {}) {
  const ran: string[] = [], children: Child[] = []
  on('agent.list', () => ({ value: AGENTS }) as never)
  on('env.get', (_$, e) => ({ value: o.env?.[e.name] }))
  let t = Date.parse('2026-11-10T12:00:00Z')
  const now = () => (o.ticking ? (t += 1000) : t) // ticking: every read is a second later than the last
  on('clock.now', () => ({ value: now() }))
  on('session.root', () => ({ value: '/desk' }))
  on('process.run', (_$, e) => {
    children.push({ argv: e.argv, cwd: e.init?.cwd, env: e.init?.env })
    return { value: { exitCode: o.exitCode ?? 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('tool.call', (_$, e) => {
    const command = (e as { command: string }).command
    ran.push(command)
    o.ticking?.ranAt.push(now())
    return (o.out ? o.out(command) : shell(`board: posted ${ID}\n`)) as never
  })
  return { ran, children }
}
type Call = { tool: string, command: string, agentId?: string }
const denied = (r: object) => 'deny' in r && typeof r.deny === 'string'
const reason = (r: object) => (denied(r) ? (r as { deny: string }).deny : '')
const stampOf = (c: Child) => ({ args: c.argv.slice(2), env: c.env, cwd: c.cwd, desk: c.argv[0] === 'node' && /\/bin\/desk\.mjs$/.test(c.argv[1] ?? '') })
const SINCE = '2026-11-10T12:00:00.000Z'

test('names reads a board post by command words: a note or a grep that quotes them is none', () => {
  const posts: [string, string, number][] = [
    ['desk board post note s hi', 'Bash', 1],
    ['./desk board --repo a post note s hi', 'Bash', 1],
    ['./desk --repo a board post note s hi', 'Bash', 1],
    ['node /x/agent-desk/bin/desk.mjs board post note s hi', 'Bash', 1],
    ['"C:/AgentDesk/Desk/desk" board post note s hi', 'Bash', 1],
    ['cd w && ./desk board post note s a; ./desk board post note s b', 'Bash', 2],
    [`& 'node' 'C:\\Desk\\node_modules\\agent-desk\\bin\\desk.mjs' board post note s hi`, 'PowerShell', 1],
    [`$env:DESK_HOME = 'C:\\Desk'; node "C:\\Desk\\desk.mjs" board post note s hi`, 'PowerShell', 1],
    ['desk todo note T-1 "then run desk board post verdict"', 'Bash', 0],
    ['grep -n "desk board post" docs/commands.md', 'Bash', 0],
    [`Select-String -Pattern 'desk board post' docs\\commands.md`, 'PowerShell', 0],
    ['desk board list', 'Bash', 0],
    ['git status', 'PowerShell', 0],
    ['echo "unclosed desk board post', 'Bash', 1], // unreadable: the text fallback
    ['desk wt prove s --measured "a: 1 -> 2"', 'Bash', 1],
    ['./desk --repo x wt prove s --measured "a: 1 -> 2"', 'Bash', 1],
    ['desk wt --repo x prove s --measured "a: 1 -> 2"', 'Bash', 1],
    ['node /x/agent-desk/bin/desk.mjs wt prove s --measured "a: 1 -> 2"', 'Bash', 1],
    ['desk wt prove s', 'Bash', 0],
    ['desk wt prove s --fresh', 'Bash', 0],
    ['desk todo note T-1 "desk wt prove s --measured"', 'Bash', 0],
  ]
  for (const [cmd, tool, n] of posts) expect([cmd, names(cmd, tool)]).toEqual([cmd, n])
})

test('markers reads whole marker lines, CRLF too, deduped and capped at the post count', () => {
  const a = 'aaaaaaaaaaaaaaaa', b = 'bbbbbbbbbbbbbbbb'
  expect(markers(`board: posted ${a}\r\nok\r\n`, 1)).toEqual([a])
  expect(markers(`board: posted ${a}\nboard: posted ${a}\nboard: posted ${b}\n`, 5)).toEqual([a, b])
  expect(markers(`board: posted ${a}\nboard: posted ${b}\n`, 1)).toEqual([a])
  expect(markers(`x board: posted ${a}\nboard: posted ${a}x\nboard: posted ABCDEF0123456789\n`, 5)).toEqual([])
})

test('a board post reaches Bash and PowerShell byte for byte, then one stamp child runs as the calling agent', async ($, on) => {
  const { ran, children } = engine(on)
  const cases: [string, string | undefined, string][] = [['Bash', 'r1', 'reviewer'], ['Bash', 'v1', 'verifier'], ['Bash', 'l1', 'lead'], ['Bash', 'x1', 'subagent'], ['Bash', 'gone', 'subagent'], ['Bash', undefined, 'main'], ['PowerShell', 'r1', 'reviewer']]
  for (const [tool, agentId, agent] of cases) {
    ran.length = children.length = 0
    const command = tool === 'PowerShell' ? `${POST} # done` : 'desk board --repo a post note s hi'
    const r = await $.tool.call({ tool, command, agentId } as never) as { context?: string[] }
    expect([tool, agentId, ran, denied(r), r.context]).toEqual([tool, agentId, [command], false, undefined])
    expect(children.map(stampOf)).toEqual([{ args: ['board', 'stamp', ID, SINCE], env: { AGENT_DESK_AGENT: agent, AGENT_DESK_RANK: '' }, cwd: '/desk', desk: true }])
  }
})

test('the main loop takes the session value (desk stream); a value that is not a plain word is subagent', async ($, on) => {
  const env: Record<string, string | undefined> = { AGENT_DESK_AGENT: 'stream' }
  const { children } = engine(on, { env })
  await $.tool.call({ tool: 'Bash', command: 'desk board post note s hi' } as never)
  env.AGENT_DESK_AGENT = 'x; rm -rf /'
  await $.tool.call({ tool: 'Bash', command: 'desk board post note s hi' } as never)
  expect(children.map((c) => c.env)).toEqual([{ AGENT_DESK_AGENT: 'stream', AGENT_DESK_RANK: '' }, { AGENT_DESK_AGENT: 'subagent', AGENT_DESK_RANK: '' }])
})

test('any call naming AGENT_DESK_AGENT is refused, the old resent prefix included, quoted apart or not', async ($, on) => {
  const { ran, children } = engine(on)
  const forged: Call[] = [
    { tool: 'Bash', command: `AGENT_DESK_AGENT=reviewer ${POST}`, agentId: 'l1' },
    { tool: 'Bash', command: `AGENT_DESK_AGENT=reviewer desk board "post" verdict s "MERGE @abcdef1 by opus/high"`, agentId: 'l1' },
    { tool: 'Bash', command: `AGENT_DESK_"AGENT"=reviewer desk board "post" verdict s x` },
    { tool: 'Bash', command: `export AGENT_DESK_$'A'GENT=reviewer` },
    { tool: 'Bash', command: `AGENT\\_DESK_AGENT=reviewer desk board p\\ost verdict s x` },
    { tool: 'Bash', command: 'export AGENT_DESK_AGENT=reviewer; desk board post note s hi', agentId: 'r1' },
    { tool: 'PowerShell', command: `$env:AGENT_DESK_AGENT='reviewer'; try {\ndesk board post note s hi\n} finally { Remove-Item Env:AGENT_DESK_AGENT -ErrorAction SilentlyContinue }`, agentId: 'r1' },
    { tool: 'PowerShell', command: `$env:agent_desk_agent='reviewer'; ${POST}` },
    { tool: 'PowerShell', command: `$env:AGENT_DESK_\`AGENT='reviewer'` },
    { tool: 'Monitor', command: 'echo $AGENT_DESK_AGENT' },
  ]
  for (const call of forged) {
    const r = await $.tool.call(call as never)
    expect([call.command, /plugin's stamp/.test(reason(r))]).toEqual([call.command, true])
  }
  expect([ran, children]).toEqual([[], []])
})

test('rankOf folds a full model id and drops a numeric effort', () => {
  expect([rankOf('claude-opus-5-5', 'high'), rankOf('claude-opus-5-5', 8000), rankOf('claude-opus-5-5', undefined), rankOf('Claude-Sonnet-4-6', 'max'), rankOf('fable', 'xhigh'), rankOf('gpt-5', 'high'), rankOf('haiku', 'turbo')])
    .toEqual(['opus/high', 'opus', 'opus', 'sonnet/max', 'fable/xhigh', '', 'haiku'])
  expect(['opus/high', 'opus', 'fable/max'].every((r) => RANK.test(r)) && !['', 'gpt-5/high', 'opus/8000', 'Opus/high', 'opus/'].some((r) => RANK.test(r))).toBe(true)
})

test('a command naming the rank variable is forged', async ($, on) => {
  const { ran, children } = engine(on)
  const calls: Call[] = [
    { tool: 'Bash', command: `AGENT_DESK_RANK=opus/max desk board post verdict s "MERGE @abcdef1 by opus/max"`, agentId: 'r1' },
    { tool: 'Bash', command: 'echo $agent_desk_rank' },
    { tool: 'Bash', command: `AGENT_DESK_"RANK"=opus/max desk board post note s hi` },
    { tool: 'PowerShell', command: `$env:AGENT_DESK_RANK='opus/max'; ${POST}`, agentId: 'r1' },
    { tool: 'PowerShell', command: `$env:AGENT_DESK_\`RANK='opus/max'` },
    { tool: 'Monitor', command: 'echo $AGENT_DESK_RANK' },
  ]
  for (const call of calls) {
    const r = await $.tool.call(call as never)
    expect([call.command, /AGENT_DESK_RANK are the plugin's stamp/.test(reason(r))]).toEqual([call.command, true])
  }
  expect([ran, children]).toEqual([[], []])
})

test('a command naming board stamp is refused in either shell, quoted apart or not', async ($, on) => {
  const { ran, children } = engine(on)
  const calls: Call[] = [
    { tool: 'Bash', command: `desk board stamp ${ID} 2026-11-10T00:00:00Z` },
    { tool: 'Bash', command: `./desk board "stamp" ${ID} 2026-11-10T00:00:00Z`, agentId: 'r1' },
    { tool: 'Bash', command: `./desk board --repo a stamp ${ID} x` },
    { tool: 'PowerShell', command: `node C:\\x\\bin\\desk.mjs board 'stamp' ${ID} x` },
    { tool: 'Monitor', command: `desk board stamp ${ID} x` },
  ]
  for (const call of calls) expect([call.command, /only the plugin runs board stamp/.test(reason(await $.tool.call(call as never)))]).toEqual([call.command, true])
  expect([ran, children]).toEqual([[], []])
})

test('a MERGE from an agent that does not count is refused before it runs; blocking verdicts and counting agents go through', async ($, on) => {
  const { ran } = engine(on)
  const cases: [string, string, string | undefined, boolean][] = [
    ['Bash', POST, 'l1', true],
    ['PowerShell', POST, 'l1', true],
    ['Bash', 'desk board "post" verdict s "MERGE @abcdef1 by sonnet/low"', 'l1', true],
    ['Bash', 'desk board --repo a post verdict s "MERGE @abcdef1 by opus/high"', 'l1', true],
    ['Bash', 'desk board post --repo a verdict s "MERGE @abcdef1 by opus/high"', 'l1', true],
    ['Bash', 'desk board --repo a post verdict s "MERGE @abcdef1 by opus/high"', 'r1', false],
    ['Bash', 'desk board post verdict s "MERGE @abcdef1 spot-check"', 'gone', true],
    ['Bash', `desk board post verdict s 'MERGE @abcdef1 overrides: rerun'`, 'x1', true],
    ['Bash', 'desk board post verdict s "MERGE  @abcdef1 by sonnet/low"', 'l1', true],
    ['Bash', 'desk board post verdict s "DO NOT MERGE @abcdef1 by sonnet/low"', 'l1', false],
    ['Bash', 'desk board post verdict s "MERGE AFTER FIXES @abcdef1 by sonnet/low bug: x"', 'l1', false],
    ['Bash', 'desk board post verdict s "FIXES NEEDED @abcdef1 by sonnet/low bug: x"', 'l1', false],
    ['Bash', 'desk board post note s "MERGE @abcdef1 by opus/high"', 'l1', false],
    ['Bash', POST, 'r1', false],
    ['Bash', POST, 'v1', false],
    ['Bash', POST, undefined, false],
  ]
  for (const [tool, command, agentId, refused] of cases) {
    const r = await $.tool.call({ tool, command, agentId } as never)
    expect([tool, command, agentId, /reviewer or (a )?verifier/.test(reason(r))]).toEqual([tool, command, agentId, refused])
  }
  expect(ran.length).toBe(cases.filter(([, , , refused]) => !refused).length)
})

test('a lens-reviewer MERGE is refused before it runs; its FIXES NEEDED runs and is stamped lens-reviewer', async ($, on) => {
  const { ran, children } = engine(on)
  expect(reason(await $.tool.call({ tool: 'Bash', command: POST, agentId: 'lr1' } as never))).toMatch(/reviewer or (a )?verifier/)
  expect([ran, children]).toEqual([[], []])
  const fixes = 'desk board post verdict s "FIXES NEEDED @abcdef1 by opus/high security: x"'
  expect(denied(await $.tool.call({ tool: 'Bash', command: fixes, agentId: 'lr1' } as never))).toBe(false)
  expect([ran, children.map((c) => c.env?.AGENT_DESK_AGENT)]).toEqual([[fixes], ['lens-reviewer']])
})

test('a stream main loop cannot post a MERGE', async ($, on) => {
  engine(on, { env: { AGENT_DESK_AGENT: 'stream' } })
  expect(denied(await $.tool.call({ tool: 'Bash', command: POST } as never))).toBe(true)
})

test('a MERGE through Monitor or in the background is refused from any agent; a note there runs as written, unstamped', async ($, on) => {
  const { ran, children } = engine(on)
  const merges = [
    { tool: 'Monitor', command: POST, agentId: 'r1', description: 'd', timeout_ms: 1000 },
    { tool: 'Bash', command: POST, agentId: 'r1', run_in_background: true },
    { tool: 'PowerShell', command: POST, run_in_background: true },
  ]
  for (const call of merges) expect([call.tool, /foreground call/.test(reason(await $.tool.call(call as never)))]).toEqual([call.tool, true])
  expect(ran).toEqual([])
  await $.tool.call({ tool: 'Monitor', command: 'desk board post note s hi', agentId: 'r1', description: 'd', timeout_ms: 1000 } as never)
  await $.tool.call({ tool: 'Bash', command: 'desk board post note s hi', agentId: 'r1', run_in_background: true } as never)
  expect([ran, children]).toEqual([['desk board post note s hi', 'desk board post note s hi'], []])
  const r = await $.tool.call({ tool: 'Monitor', ws: { url: 'ws://x' }, description: 'd', timeout_ms: 1000 } as never)
  expect(denied(r)).toBe(false)
})

test('two posts at once (reviewer, lead) each run a stamp child with their own agent and their own id', async ($, on) => {
  const ids: Record<string, string> = { one: '1111111111111111', two: '2222222222222222' }
  let release = () => {}
  const gate = new Promise<void>((res) => { release = res })
  const { children } = engine(on, {
    out: async (command: string) => {
      const word = command.split(' ').at(-1)!
      if (word === 'one') await gate; else release() // the reviewer's call waits until the lead's is in flight
      return shell(`board: posted ${ids[word]}\n`)
    },
  })
  await Promise.all([
    $.tool.call({ tool: 'Bash', command: 'desk board post note s one', agentId: 'r1' } as never),
    $.tool.call({ tool: 'PowerShell', command: 'desk board post note s two', agentId: 'l1' } as never),
  ])
  const byId = Object.fromEntries(children.map((c) => [c.argv[4], c.env?.AGENT_DESK_AGENT]))
  expect(byId).toEqual({ '1111111111111111': 'reviewer', '2222222222222222': 'lead' })
})

test('the marker is read from stdout, then a persisted output file, then the text the model read', async ($, on) => {
  const outs: unknown[] = [
    { result: { stdout: 'preview', stderr: '', interrupted: false, persistedOutputPath: '/tr/out.txt' } },
    { result: { stdout: 'no marker' }, text: `board: posted ${ID}` },
    { deny: `failed\nboard: posted ${ID}` },
  ]
  let n = 0
  const read: string[] = []
  on('fs.read', (_$, e) => (read.push(e.path), { value: `x\nboard: posted ${ID}\n` }))
  const { children } = engine(on, { out: () => outs[n++] })
  for (let i = 0; i < outs.length; i++) await $.tool.call({ tool: 'Bash', command: 'desk board post note s hi', agentId: 'r1' } as never)
  expect([read.map((p) => p.replaceAll('\\', '/').endsWith('/tr/out.txt')), children.map((c) => c.argv[4])]).toEqual([[true], [ID, ID, ID]]) // the engine resolves the path
})

test('a post whose output redact rewrites is still stamped from the stdout, with the marker id and the calling agent', async ($, on) => {
  const id = '9f3a1c7e5b20d84e', mail = `jdoe@${'realcorp.io'}`
  on('ui.notice', () => ({ value: undefined }))
  const { ran, children } = engine(on, { out: () => shell(`posted for ${mail}\nboard: posted ${id}\n`) })
  const r = await $.tool.call({ tool: 'Bash', command: POST, agentId: 'r1' } as never) as { result: { stdout: string } }
  expect([ran, r.result.stdout.includes(mail), r.result.stdout.includes(`board: posted ${id}`)]).toEqual([[POST], false, true])
  expect(children.map(stampOf)).toEqual([{ args: ['board', 'stamp', id, SINCE], env: { AGENT_DESK_AGENT: 'reviewer', AGENT_DESK_RANK: '' }, cwd: '/desk', desk: true }])
})

test('an echoed old marker adds no id: at most one per post the command runs', async ($, on) => {
  const old = 'aaaaaaaaaaaaaaaa'
  const { children } = engine(on, { out: () => shell(`board: posted ${old}\nboard: posted ${ID}\n`) })
  await $.tool.call({ tool: 'Bash', command: 'cat log; desk board post note s hi', agentId: 'r1' } as never)
  expect(children.map((c) => c.argv.slice(4))).toEqual([[old, SINCE]]) // the CLI refuses the old line (older than since): fails closed
})

test('no marker (an old CLI, or output cut before it) runs no child and adds no note',async ($, on) => {
  const { children } = engine(on, { out: () => shell('posted by an old CLI\n') })
  const r = await $.tool.call({ tool: 'Bash', command: POST, agentId: 'r1' } as never) as { context?: string[] }
  expect([children, r.context]).toEqual([[], undefined])
})

test('a nonzero stamp child adds the note to the result, keeping the context beneath', async ($, on) => {
  const { children } = engine(on, { exitCode: 1, out: () => ({ ...shell(`board: posted ${ID}\n`), context: ['beneath'] }) })
  const r = await $.tool.call({ tool: 'Bash', command: POST, agentId: 'r1' } as never) as { result: { stdout: string }, context?: string[] }
  expect(children.length).toBe(1)
  expect(r.result.stdout).toBe(`board: posted ${ID}\n`)
  expect(r.context).toEqual(['beneath', 'agent-desk: MERGE not stamped; post it again in its own foreground call'])
})

test('a stamp child that throws adds the note too', async ($, on) => {
  on('agent.list', () => ({ value: AGENTS }) as never)
  on('env.get', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('session.root', () => ({ value: '/desk' }))
  on('process.run', () => { throw new Error('timed out') })
  on('tool.call', () => shell(`board: posted ${ID}\n`) as never)
  const r = await $.tool.call({ tool: 'PowerShell', command: POST, agentId: 'v1' } as never) as { context?: string[] }
  expect(r.context?.some((c) => /MERGE not stamped/.test(c))).toBe(true)
})

test('since is taken before the post runs: the stamp child never gets a time later than the call', async ($, on) => {
  const ticking = { ranAt: [] as number[] }
  const { children } = engine(on, { ticking })
  await $.tool.call({ tool: 'Bash', command: POST, agentId: 'r1' } as never)
  const since = Date.parse(children[0]!.argv.at(-1)!)
  expect([ticking.ranAt.length, since <= ticking.ranAt[0]!]).toEqual([1, true])
})

test('a refused call that printed a marker and whose stamp child fails ends with the note', async ($, on) => {
  const { children } = engine(on, { exitCode: 1, out: () => ({ deny: `refused\nboard: posted ${ID}` }) })
  const r = await $.tool.call({ tool: 'Bash', command: POST, agentId: 'r1' } as never)
  expect([children.length, reason(r)]).toEqual([1, `refused\nboard: posted ${ID}\nagent-desk: MERGE not stamped; post it again in its own foreground call`])
})

test('a MERGE the word reader does not see runs as written with the note and no child', async ($, on) => {
  const { ran, children } = engine(on)
  const command = `bash -c "desk board post verdict s 'MERGE @abcdef1 by opus/high'"`
  const r = await $.tool.call({ tool: 'Bash', command, agentId: 'r1' } as never) as { context?: string[] }
  expect([ran, children, r.context]).toEqual([[command], [], [UNSEEN_MERGE]])
})

test('a todo note that only quotes a MERGE post gets the conditional note, not an order to post', async ($, on) => {
  const { children } = engine(on)
  const command = `desk todo note T-1 "then run desk board post verdict s 'MERGE @abcdef1 by opus/high'"`
  const r = await $.tool.call({ tool: 'Bash', command, agentId: 'r1' } as never) as { context?: string[] }
  expect([children, r.context]).toEqual([[], [UNSEEN_MERGE]])
  expect(UNSEEN_MERGE).toMatch(/^agent-desk: if this call posted a MERGE/)
})

test('a failed agent lookup runs the post as written and starts no child: the line keeps the agent the CLI recorded', async ($, on) => {
  const ran: string[] = []
  let children = 0
  on('agent.list', () => { throw new Error('down') })
  on('env.get', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('process.run', () => (children++, { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('tool.call', (_$, e) => (ran.push((e as { command: string }).command), shell(`board: posted ${ID}\n`)) as never)
  await $.tool.call({ tool: 'Bash', command: POST, agentId: 'l1' } as never)
  expect([ran, children]).toEqual([[POST], 0])
})

test('a command that is not a board post runs unchanged and starts no child', async ($, on) => {
  const { ran, children } = engine(on)
  const commands = ['git status', 'desk todo note T-1 "then run desk board post verdict"', 'grep -rn "board post" docs']
  for (const command of commands) await $.tool.call({ tool: 'Bash', command, agentId: 'r1' } as never)
  await $.tool.call({ tool: 'PowerShell', command: 'git status' } as never)
  expect([ran, children]).toEqual([[...commands, 'git status'], []])
})
