import type { On, SessionCompactInput, SessionMessage } from 'claude-code'
import { expect, test } from 'claude-code/testing'

const big = (c: string) => c.repeat(20_000)
const filler = (n: number): SessionMessage[] =>
  Array.from({ length: n }, (_, i) => ({ role: i % 2 ? 'user' : 'assistant', text: `turn ${i}`, toolUses: [] }))

function transcript(): SessionMessage[] {
  return [
    { role: 'user', text: 'start', toolUses: [] },
    { role: 'assistant', text: '', toolUses: [
      { tool_use_id: 'read', tool: 'Read', input: { file_path: 'a.ts' } },
      { tool_use_id: 'agent', tool: 'Agent', input: { prompt: 'x' } },
      { tool_use_id: 'status', tool: 'Bash', input: { command: 'git status' } },
      { tool_use_id: 'fail', tool: 'Bash', input: { command: 'npm test' } },
      { tool_use_id: 'edit', tool: 'Write', input: { file_path: 'b.ts', content: big('w') } },
    ] },
    { role: 'user', text: '', toolUses: [], toolResults: [
      { tool_use_id: 'read', text: big('r'), isError: false },
      { tool_use_id: 'agent', text: big('a'), isError: false },
      { tool_use_id: 'status', text: big('s'), isError: false },
      { tool_use_id: 'fail', text: big('f'), isError: true },
      { tool_use_id: 'edit', text: 'ok', isError: false },
    ] },
    ...filler(8),
  ]
}

function engine(on: On, seen: SessionCompactInput[]) {
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 200_000, window: 1_000_000, percent: 20 }, rateLimits: [] } }))
  on('ui.toast', () => ({ value: undefined }))
  on('session.compact', (_$, e) => {
    seen.push(e)
    return { messages: [{ role: 'assistant' as const, text: 'summary', toolUses: [] }] }
  })
}

test('auto compaction cuts re-readable output and keeps the rest word for word', async ($, on) => {
  const seen: SessionCompactInput[] = []
  engine(on, seen)
  const before = transcript()
  const r = await $.session.compact({ trigger: 'auto', messages: before })

  expect(seen.length).toBe(0) // the engine's summary never ran
  if (r.messages === undefined) throw new Error('compaction was skipped')
  const results = r.messages?.[2]?.toolResults ?? []
  const text = (id: string) => results.find((x) => x.tool_use_id === id)?.text ?? ''
  expect(text('read').length < 1000).toBe(true)
  expect(text('read')).toContain('[pruned')
  expect(text('agent').length).toBe(20_000)
  expect(text('status').length).toBe(20_000)
  expect(text('fail').length).toBe(20_000)
  const content = String(r.messages?.[1]?.toolUses.find((u) => u.tool === 'Write')?.input.content)
  expect(content).toContain('file on disk')
  expect(r.messages?.slice(-8).map((m) => m.text)).toEqual(before.slice(-8).map((m) => m.text))
  expect(r.tokensBefore).toBe(200_000)
})

test('a snapshot through PowerShell or git -C stays whole, other git output is cut', async ($, on) => {
  engine(on, [])
  const calls = [
    ['dash-c', 'Bash', 'git -C /repo status --short'],
    ['quoted', 'Bash', 'git -C "/my repo" stash list'],
    ['ps', 'PowerShell', 'git status'],
    ['ps-dash-c', 'PowerShell', 'git -C C:\\repo status'],
    ['ps-single', 'PowerShell', "git -C 'C:\\my repo' status"],
    ['log', 'Bash', 'git -C /repo log'],
    ['ps-log', 'PowerShell', 'git log'],
    ['ps-log-p', 'PowerShell', 'git log -p'],
  ]
  const r = await $.session.compact({ trigger: 'auto', messages: [
    { role: 'user', text: 'start', toolUses: [] },
    { role: 'assistant', text: '', toolUses: calls.map(([tool_use_id, tool, command]) => ({ tool_use_id: tool_use_id!, tool: tool!, input: { command } })) },
    { role: 'user', text: '', toolUses: [], toolResults: calls.map(([tool_use_id]) => ({ tool_use_id: tool_use_id!, text: big('s'), isError: false })) },
    ...filler(8),
  ] })
  const kept = r.messages?.[2]?.toolResults?.filter((x) => x.text.length === 20_000).map((x) => x.tool_use_id)
  expect(kept).toEqual(['dash-c', 'quoted', 'ps', 'ps-dash-c', 'ps-single'])
})

// As the engine hands them over: one response's parallel calls are separate rows, each with a handle.
function parallelCalls(
  first: SessionMessage['toolUses'][number],
  second: SessionMessage['toolUses'][number] = { tool_use_id: 'r2', tool: 'Read', input: { file_path: 'b.ts' }, text: big('r') },
): SessionMessage[] {
  return [
    { role: 'user', text: 'start', toolUses: [], handle: 'h0' },
    { role: 'assistant', text: '', handle: 'a1', toolUses: [first] },
    { role: 'assistant', text: '', handle: 'a2', toolUses: [second] },
    { role: 'user', text: '', toolUses: [], handle: 'u1', toolResults: [{ tool_use_id: first.tool_use_id, text: big('r'), isError: false }] },
    { role: 'user', text: '', toolUses: [], handle: 'u2', toolResults: [{ tool_use_id: second.tool_use_id, text: big('r'), isError: false }] },
    ...filler(8),
  ]
}

test('parallel calls keep their handles while their results are cut', async ($, on) => {
  engine(on, [])
  const first = { tool_use_id: 'r1', tool: 'Read', input: { file_path: 'a.ts' }, text: big('r') }
  const r = await $.session.compact({ trigger: 'auto', agentId: 'a1', messages: parallelCalls(first) })
  expect(r.messages?.[1]?.handle).toBe('a1')
  expect(r.messages?.[2]?.handle).toBe('a2')
  expect(r.messages?.[3]?.toolResults?.[0]?.text).toContain('[pruned')
  expect(r.messages?.[4]?.toolResults?.[0]?.text).toContain('[pruned')
})

test('a write call running in parallel stays whole, with its handle', async ($, on) => {
  engine(on, [])
  const first = { tool_use_id: 'w1', tool: 'Write', input: { file_path: 'a.ts', content: big('w') }, text: 'ok' }
  const r = await $.session.compact({ trigger: 'auto', agentId: 'a1', messages: parallelCalls(first) })
  expect(r.messages?.[1]?.handle).toBe('a1')
  expect(String(r.messages?.[1]?.toolUses[0]?.input.content).length).toBe(20_000)
})

test('a write call last in its parallel group stays whole, with its handle', async ($, on) => {
  engine(on, [])
  const first = { tool_use_id: 'r1', tool: 'Read', input: { file_path: 'a.ts' }, text: big('r') }
  const second = { tool_use_id: 'w2', tool: 'Write', input: { file_path: 'b.ts', content: big('w') }, text: 'ok' }
  const r = await $.session.compact({ trigger: 'auto', agentId: 'a1', messages: parallelCalls(first, second) })
  expect(r.messages?.[2]?.handle).toBe('a2')
  expect(String(r.messages?.[2]?.toolUses[0]?.input.content).length).toBe(20_000)
})

test('a subagent compaction is pruned too', async ($, on) => {
  const seen: SessionCompactInput[] = []
  engine(on, seen)
  const r = await $.session.compact({ trigger: 'auto', agentId: 'a1', messages: transcript() })
  expect(seen.length).toBe(0)
  expect(r.messages?.[2]?.toolResults?.[0]?.text).toContain('[pruned')
})

test('a small saving, or a manual /compact, goes to the summary', async ($, on) => {
  const seen: SessionCompactInput[] = []
  engine(on, seen)
  const talk: SessionMessage[] = [{ role: 'user', text: big('t'), toolUses: [] }, ...filler(12)]
  await $.session.compact({ trigger: 'auto', messages: talk })
  await $.session.compact({ trigger: 'manual', messages: transcript() })
  expect(seen.length).toBe(2)
})

test("stamp child gets the calling loop's rank", async ($, on) => {
  const children: (Record<string, string> | undefined)[] = []
  const agents = [{ id: 'rk-rev', type: 'agent-desk:reviewer' }, { id: 'rk-lead', type: 'agent-desk:lead' }].map((a) => ({ ...a, description: 'd', status: 'running' }))
  on('agent.list', () => ({ value: agents }) as never)
  on('env.get', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('session.root', () => ({ value: '/desk' }))
  on('process.run', (_$, e) => (children.push(e.init?.env), { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('tool.call', () => ({ result: { stdout: 'board: posted 0123456789abcdef\n', stderr: '', interrupted: false } }) as never)
  on('turn.step', async function* (_$, e) { return { turnId: e.turnId, index: e.index, answer: 'beneath', toolUses: [] } as never })
  const step = async (o: { agentId?: string, model?: unknown, effort?: unknown }) => {
    const s = $.turn.step({ turnId: 't', index: 0, messageCount: 1, ...o } as never)
    for (;;) { const c = await s.next(); if (c.done) return c.value }
  }
  const post = async (agentId?: string) => {
    children.length = 0
    await $.tool.call({ tool: 'Bash', command: 'desk board post note s hi', agentId } as never)
    return children.map((c) => c?.AGENT_DESK_RANK)
  }
  expect([await post('rk-rev'), await post(undefined)]).toEqual([[''], ['']]) // no step yet: empty, never the session's value
  const r = await step({ agentId: 'rk-rev', model: 'claude-opus-5-5', effort: 'high' })
  expect([r.answer, r.toolUses]).toEqual(['beneath', []]) // the request still goes out
  expect([await post('rk-rev'), await post('rk-lead'), await post(undefined)]).toEqual([['opus/high'], [''], ['']]) // another loop's entry is not used
  await step({ agentId: 'rk-lead', model: 'claude-sonnet-4-6', effort: 'high' })
  await step({ model: 'claude-opus-5-5', effort: 'xhigh' })
  expect([await post('rk-rev'), await post('rk-lead'), await post(undefined)]).toEqual([['opus/high'], ['sonnet/high'], ['opus/xhigh']])
  await step({ agentId: 'rk-rev', model: 'gpt-5', effort: 'high' })
  expect(await post('rk-rev')).toEqual(['']) // a newer request replaces the entry
})

test("a validator's wt prove --measured call is stamped validator", async ($, on) => {
  const children: { argv: readonly string[], env?: Record<string, string> }[] = []
  on('agent.list', () => ({ value: [{ id: 'va', type: 'agent-desk:validator', description: 'd', status: 'running' }] }) as never)
  on('env.get', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('session.root', () => ({ value: '/desk' }))
  on('process.run', (_$, e) => (children.push({ argv: e.argv, env: e.init?.env }), { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('tool.call', () => ({ result: { stdout: 'board: posted 0123456789abcdef\nmeasured @abcdef1 a: 1 -> 2\n', stderr: '', interrupted: false } }) as never)
  await $.tool.call({ tool: 'Bash', command: 'desk wt prove s --measured "a: 1 -> 2"', agentId: 'va' } as never)
  expect(children.map((c) => [c.argv.slice(2, 4), c.env?.AGENT_DESK_AGENT])).toEqual([[['board', 'stamp'], 'validator']])
})

test('the merge guard child starts only for a command that parses to a push or merge', async ($, on) => {
  let scripts = 0
  const ok = { value: { exitCode: 0, stdout: '/desk', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  on('process.run', (_, e) => {
    if (!e.argv.some((a) => a.endsWith('merge-guard.mjs'))) return ok
    scripts++
    return { value: { ...ok.value, stdout: '{}' } }
  })
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: '/worktree' }))
  on('session.root', () => ({ value: '/desk' }))
  on('tool.call', () => ({ result: 'ran' }) as never)
  await $.session.start({ cwd: '/desk', surface: 'terminal', isInteractive: false })
  const started = async (command: string) => {
    scripts = 0
    await $.tool.call({ tool: 'Bash', command } as never)
    return scripts
  }
  for (const command of ['git commit -m "merge fix"', 'git stash push', 'git merge-base a b', 'grep -r merge .']) expect([command, await started(command)]).toEqual([command, 0])
  for (const command of ['git push origin main', 'gh pr merge 5', 'git push origin "unterminated']) expect([command, await started(command)]).toEqual([command, 1])
})

test("the suite guard denies a repo's check line that came from the one `home --json` call", async ($, on) => {
  const answer = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
  on('process.run', (_, e) => answer(e.argv[2] === 'home' ? JSON.stringify({ home: '/desk', scratch: null, suiteLines: ['make verify-all'] }) : '{}'))
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: '/worktree' }))
  on('session.root', () => ({ value: '/desk' }))
  on('tool.call', () => ({ result: 'ran' }) as never)
  await $.session.start({ cwd: '/desk', surface: 'terminal', isInteractive: false })
  expect('deny' in (await $.tool.call({ tool: 'Bash', command: 'make verify-all' } as never))).toBe(true)
  expect('deny' in (await $.tool.call({ tool: 'Bash', command: 'make lint' } as never))).toBe(false)
})

test("wt merge is denied while a review-type child of the calling loop is pending, running or waiting", async ($, on) => {
  const answer = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
  on('process.run', (_, e) => answer(e.argv[2] === 'home' ? JSON.stringify({ home: '/desk', scratch: null, suiteLines: [] }) : '{}'))
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: '/worktree' }))
  on('session.root', () => ({ value: '/desk' }))
  on('env.get', () => ({ value: undefined }))
  on('tool.call', () => ({ result: 'ran' }) as never)
  let agents: unknown[] | Error = [], reads = 0
  on('agent.list', () => {
    reads++
    if (agents instanceof Error) throw agents
    return { value: agents } as never
  })
  await $.session.start({ cwd: '/desk', surface: 'terminal', isInteractive: false })
  const call = async (tool: string, command: string, agentId?: string) => {
    const r = await $.tool.call({ tool, command, agentId } as never)
    return 'deny' in r ? r.deny : 'ran'
  }
  const reviewer = { id: 'rev1', type: 'agent-desk:reviewer', description: 'd', status: 'running', parentId: 'lead1' }
  const held = (target: string) => `a reviewer of this loop is still running (reviewer) and holds every merge, ${target} included: wait for its report, then merge`

  agents = [reviewer]
  for (const tool of ['Bash', 'PowerShell', 'Monitor']) expect([tool, await call(tool, 'desk wt merge s', 'lead1')]).toEqual([tool, held('s')])
  expect(await call('Bash', 'desk wt merge s', 'lead2')).toBe('ran') // another loop's reviewer
  reads = 0
  expect(await call('Bash', 'git commit -m "desk wt merge s"', 'lead1')).toBe('ran')
  expect(reads).toBe(0) // quoted words: the list is not read

  agents = [{ ...reviewer, parentId: undefined, status: 'pending' }]
  const unread = 'a reviewer of this loop is still running (reviewer): wait for its report, then merge' // a reviewer under no lead holds --ready too
  expect(await call('Bash', 'desk wt merge --ready')).toBe(unread) // the main loop's own child

  const lead = { id: 'lead1', type: 'agent-desk:lead', description: 'Lead s T-1', status: 'running' }
  agents = [lead, reviewer]
  expect(await call('Bash', 'desk wt merge bar')).toBe('ran') // a lead's reviewer holds only its slug's merge
  expect(await call('Bash', 'desk wt merge --ready')).toBe('reviewers of s are still running: run desk wt merge --ready --skip s') // T-1171
  expect(await call('Bash', 'desk wt merge --ready --skip s')).toBe('ran')
  expect(await call('Bash', 'desk wt merge s')).toBe('a reviewer of s is still running (reviewer): wait for its report, then merge')
  agents = [{ ...lead, description: 'd' }, reviewer]
  const noSlug = 'a reviewer under a lead whose description names no slug (want "Lead <slug> T-n") is still running (reviewer) and holds every merge: wait for its report, then merge'
  for (const cmd of ['desk wt merge --ready', 'desk wt merge --ready --skip s', 'desk wt merge bar']) expect([cmd, await call('Bash', cmd)]).toEqual([cmd, noSlug])
  agents = [lead, { ...reviewer, status: 'completed' }]
  expect(await call('Bash', 'desk wt merge --ready')).toBe('ran')

  agents = [{ ...reviewer, status: 'waiting' }] // on its own background check
  expect(await call('Bash', 'desk wt merge s', 'lead1')).toBe(held('s'))

  agents = [{ ...reviewer, status: 'completed' }]
  for (const tool of ['Bash', 'PowerShell', 'Monitor']) expect([tool, await call(tool, 'desk wt merge s', 'lead1')]).toEqual([tool, 'ran'])
  agents = []
  expect(await call('Bash', 'desk wt merge s', 'lead1')).toBe('ran')
  agents = new Error('agent list failed')
  for (const tool of ['Bash', 'PowerShell', 'Monitor']) expect([tool, await call(tool, 'desk wt merge s', 'lead1')]).toEqual([tool, 'ran'])
})

test('a second auto compaction after a prune falls back to the summary', async ($, on) => {
  const seen: SessionCompactInput[] = []
  engine(on, seen)
  const once = await $.session.compact({ trigger: 'auto', messages: transcript() })
  await $.session.compact({ trigger: 'auto', messages: once.messages ?? [] })
  expect(seen.length).toBe(1)
})

test('an agent-desk spawn below its tier from `home --json` is denied in a desk and not outside one', async ($, on) => {
  let inDesk = true, reads = 0
  const answer = (exitCode: number, stdout: string) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
  on('process.run', (_, e) => (e.argv[2] === 'home' ? (inDesk ? answer(0, JSON.stringify({ home: '/desk', scratch: null, suiteLines: [], tiers: { lead: 'opus/medium' } })) : answer(1, '')) : answer(0, '{}')))
  on('fs.read', (_$, e) => (e.path.replace(/\\/g, '/').endsWith('/agents/lead.md') ? (reads++, { value: '---\nname: lead\nmodel: sonnet\neffort: medium\n---\n' }) : { value: '' }))
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: '/worktree' }))
  on('session.root', () => ({ value: '/desk' }))
  on('tool.call', () => ({ result: 'ran' }) as never)
  const spawn = async (input: object) => {
    const r = await $.tool.call({ tool: 'Agent', description: 'd', prompt: 'p', ...input } as never)
    return ('deny' in r ? r.deny : undefined) ?? 'ran'
  }
  await $.session.start({ cwd: '/desk', surface: 'terminal', isInteractive: false })
  expect(await spawn({ subagent_type: 'agent-desk:lead', model: 'sonnet' })).toBe('agent-desk: lead runs at opus/medium in this desk\'s settings and this spawn is sonnet/medium: pass model "opus" and effort "medium"')
  expect((await spawn({ subagent_type: 'agent-desk:lead' })).startsWith('agent-desk: lead runs at opus/medium')).toBe(true) // sonnet from the agent file
  expect(await spawn({ subagent_type: 'agent-desk:lead', model: 'opus' })).toBe('ran')
  expect(await spawn({ subagent_type: 'Explore', model: 'haiku' })).toBe('ran')
  expect(reads).toBe(1) // the agent file once per type

  inDesk = false
  reads = 0
  await $.session.start({ cwd: '/elsewhere', surface: 'terminal', isInteractive: false })
  expect(await spawn({ subagent_type: 'agent-desk:lead', model: 'haiku', effort: 'low' })).toBe('ran')
  expect(reads).toBe(0)
})

test('a lead spawn at a token cap is denied from the cap file; other types read no file; no file or no desk allows', async ($, on) => {
  let inDesk = true, file: string | null = '', reads = 0
  const answer = (exitCode: number, stdout: string) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
  on('process.run', (_, e) => (e.argv[2] === 'home' ? (inDesk ? answer(0, JSON.stringify({ home: '/desk', scratch: '/scratch', suiteLines: [], tiers: { lead: 'opus/medium' } })) : answer(1, '')) : answer(0, '{}')))
  on('fs.read', (_$, e) => {
    if (!e.path.replace(/\\/g, '/').endsWith('/token-caps.json')) return { value: '' }
    reads++
    if (file === null) throw new Error('ENOENT')
    return { value: file }
  })
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: '/worktree' }))
  on('session.root', () => ({ value: '/desk' }))
  on('tool.call', () => ({ result: 'ran' }) as never)
  const spawn = async (input: object) => {
    const r = await $.tool.call({ tool: 'Agent', description: 'Lead caps T-4', prompt: 'p', model: 'opus', effort: 'medium', ...input } as never)
    return ('deny' in r ? r.deny : undefined) ?? 'ran'
  }
  file = JSON.stringify({ until: Date.now() + 3_600_000, day: { used: 2_500_000, cap: 2_000_000 }, todos: [] })
  await $.session.start({ cwd: '/desk', surface: 'terminal', isInteractive: false })
  expect(await spawn({ subagent_type: 'agent-desk:lead' })).toBe('Token cap reached: today used 2.5M of tokenCapDay 2.0M fresh tokens; no new lead or stream starts (raise it: desk settings set tokenCapDay <n>)')
  expect(reads).toBe(1)
  expect((await spawn({ subagent_type: 'agent-desk:lead', model: 'sonnet' })).startsWith('agent-desk: lead runs at opus/medium')).toBe(true) // the tier deny wins first
  reads = 0
  for (const t of ['agent-desk:implementer', 'Explore']) expect([t, await spawn({ subagent_type: t })]).toEqual([t, 'ran'])
  expect(reads).toBe(0) // only a lead spawn reads the cap file

  file = null
  expect(await spawn({ subagent_type: 'agent-desk:lead' })).toBe('ran') // the read rejects: fail open
  expect(reads).toBe(1)

  file = JSON.stringify({ until: Date.now() + 3_600_000, day: { used: 2_500_000, cap: 2_000_000 }, todos: [] })
  inDesk = false
  reads = 0
  await $.session.start({ cwd: '/elsewhere', surface: 'terminal', isInteractive: false })
  expect(await spawn({ subagent_type: 'agent-desk:lead' })).toBe('ran')
  expect(reads).toBe(0)
})

test('a lens-reviewer spawn is held to the reviewer tier when no settings row names it', async ($, on) => {
  on('process.run', (_, e) => ({ value: { exitCode: 0, stdout: e.argv[2] === 'home' ? JSON.stringify({ home: '/desk', scratch: null, suiteLines: [], tiers: { reviewer: 'opus/high' } }) : '{}', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('fs.read', () => ({ value: '' }))
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: '/worktree' }))
  on('session.root', () => ({ value: '/desk' }))
  on('tool.call', () => ({ result: 'ran' }) as never)
  await $.session.start({ cwd: '/desk', surface: 'terminal', isInteractive: false })
  const r = await $.tool.call({ tool: 'Agent', description: 'd', prompt: 'p', subagent_type: 'agent-desk:lens-reviewer', model: 'haiku' } as never)
  expect('deny' in r ? r.deny : 'ran').toContain('runs at opus/high')
})

test('a review spawn takes the review guard deny, fails open on a guard failure, and the tier deny wins first', async ($, on) => {
  const deny = JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 's is behind origin/main by 1' } })
  let guard: 'deny' | 'throw' | 'junk' | 'exit' = 'deny', calls = 0, inDesk = true, stdin = ''
  const answer = (exitCode: number, stdout: string) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
  on('process.run', (_, e) => {
    if (e.argv[2] === 'home') return inDesk ? answer(0, JSON.stringify({ home: '/desk', scratch: null, suiteLines: [], tiers: { reviewer: 'opus/high' } })) : answer(1, '')
    if (!String(e.argv[1]).endsWith('/scripts/review-guard.mjs')) return answer(0, '{}')
    calls++
    stdin = e.init?.stdin ?? ''
    if (guard === 'throw') throw new Error('timed out')
    return guard === 'junk' ? answer(0, 'not json') : answer(guard === 'exit' ? 1 : 0, deny)
  })
  on('fs.read', () => ({ value: '' }))
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: '/worktree' }))
  on('session.root', () => ({ value: '/desk' }))
  on('tool.call', () => ({ result: 'ran' }) as never)
  const spawn = async (subagent_type: string, model = 'opus') => {
    const r = await $.tool.call({ tool: 'Agent', description: 'd', prompt: 'review /w/adesk-s', subagent_type, model, effort: 'high' } as never)
    return ('deny' in r ? r.deny : undefined) ?? 'ran'
  }
  await $.session.start({ cwd: '/desk', surface: 'terminal', isInteractive: false })
  expect(await spawn('agent-desk:reviewer')).toBe('s is behind origin/main by 1')
  expect(await spawn('validator')).toBe('s is behind origin/main by 1')
  expect(JSON.parse(stdin)).toEqual({ cwd: '/worktree', tool_input: { subagent_type: 'validator', prompt: 'review /w/adesk-s' } })
  expect(await spawn('lens-reviewer')).toBe('s is behind origin/main by 1')
  expect(await spawn('agent-desk:structure-reviewer')).toBe('s is behind origin/main by 1')
  expect(calls).toBe(4)
  expect(await spawn('agent-desk:implementer')).toBe('ran')
  expect(calls).toBe(4) // only the four review types call the script
  expect(await spawn('agent-desk:reviewer', 'haiku')).toContain('runs at opus/high')
  expect(calls).toBe(4) // the tier deny wins before the script runs
  for (const g of ['throw', 'junk', 'exit'] as const) {
    guard = g
    expect([g, await spawn('agent-desk:reviewer')]).toEqual([g, 'ran'])
  }
  expect(calls).toBe(7)
  guard = 'deny'
  inDesk = false
  await $.session.start({ cwd: '/elsewhere', surface: 'terminal', isInteractive: false })
  expect(await spawn('agent-desk:reviewer')).toBe('ran')
  expect(calls).toBe(7) // outside a desk the script is not called
})
