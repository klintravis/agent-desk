import type { EngineInterface as Engine, Register, SessionCompacted, ToolCallResult } from 'claude-code'

import { bareType, deskType, REVIEW_STEPS } from './agenttypes.mjs'
import { decideCheck } from './decideguard.mjs'
import { reason, verdict } from './editguard.mjs'
import { mentions, parse } from './mergeguard.mjs'
import { addTurn, meter, startMeters } from './meters'
import { inDesk, recordStyle, registerPane, setWhy, startPane, trackAgents, warmOff } from './pane'
import { prune } from './prune'
import { frontMatter, spawnDenial, tierKey } from './spawnguard.mjs'
import { capDenial, capGuarded } from './tokencap.mjs'
import { suiteDenial, timeoutDenial } from './suiteguard.mjs'
import { redactPrompt, registerRedact } from './redact'
import { mergeSlugs, readyMerge, reviewWait, runsMerge } from './reviewwait.mjs'
import { agentOf, BACKGROUND_MERGE, counts, FORGED, forged, markers, mergeRefused, names, NOT_STAMPED, postsMerge, rankOf, STAMP_REFUSED, stampsRefused, UNSEEN_MERGE } from './verdictstamp.mjs'
import { AUTO_WARM, coldSend, mainRequest, mainTurn, newHold, tick, TICK } from './warmhold'

// Below this the cut is not worth it; the engine's summary runs instead.
const MIN_SAVING = 0.3
const ACTIVE = new Set(['pending', 'running'])

// The script's own folder is the session root: a subagent's worktree sits outside the desk, so findDesk cannot walk up from it.
// A declaration, not an arrow: the engine follows $ across a call only into a function declaration.
async function mergeDenial($: Engine, tool: string, command: string): Promise<string | null> {
  if (!mentions(command) || !parse(command, tool).length) return null
  const stdin = JSON.stringify({ cwd: await $.session.cwd(), tool_name: tool, tool_input: { command } })
  const p = await $.process.run(['node', `${$.plugin.root}/scripts/merge-guard.mjs`], { cwd: await $.session.root(), stdin, timeoutMs: 15_000 })
  // An allow is exit 0 with no output; a timeout rejects above. Anything else that is not a deny JSON throws.
  if (p.exitCode !== 0) throw new Error(`merge guard exited ${p.exitCode}: ${p.stderr.split('\n')[0]}`)
  if (!p.stdout.trim()) return null
  return JSON.parse(p.stdout).hookSpecificOutput?.permissionDecisionReason ?? null
}

// The shell guards in order; the first refusal wins. Each fails open: a guard bug must never block a shell call, but
// it is logged once per guard name per session (`failed`), so a crash reads apart from an allow.
// Edit guard: shell-scripted file edits (hooks/editguard.mjs, shared with scripts/edit-guard.mjs). Merge guard: under
// merge "review", no push or merge into a protected branch. Suite guard: a whole suite runs only through `desk wt check`.
// Review wait: `desk wt merge` waits while a review-type descendant of the calling loop that belongs to the merge's slugs, or for `--ready` to a slug it does not `--skip`, runs (hooks/reviewwait.mjs).
async function shellDenial($: Engine, shell: 'Bash' | 'PowerShell', command: string, desk: boolean, suiteLines: string[], agentId: string | undefined, failed: Set<string>): Promise<string | null> {
  if (!desk) return null
  const guards: { name: 'edit' | 'merge' | 'suite' | 'review-wait', run: () => string | null | Promise<string | null> }[] = [
    { name: 'edit', run: () => { const edit = verdict(command); return edit ? reason(edit) : null } },
    { name: 'merge', run: () => mergeDenial($, shell, command) },
    { name: 'suite', run: () => suiteDenial(command, shell, suiteLines) ?? timeoutDenial(command, shell) },
    { name: 'review-wait', run: async () => (runsMerge(command, shell) ? reviewWait(await $.agent.list(), agentId, mergeSlugs(command, shell) ?? readyMerge(command, shell)) : null) },
  ]
  for (const { name, run } of guards) {
    try {
      const why = await run()
      if (why) return why
    } catch (e) {
      if (failed.has(name)) continue
      failed.add(name)
      try { $.ui.log(`agent-desk: ${name} guard failed open: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]}`) } catch {}
    }
  }
  return null
}

// Spawn tier guard (spawnguard.mjs): the agent file is read only when the call lacks a model or effort, once per type (a failed read counts as none).
type Front = { model?: string, effort?: string }
async function spawnCheck($: Engine, e: Front & { subagent_type?: string }, tiers: Record<string, string> | null, fronts: Map<string, Promise<Front>>): Promise<string | null> {
  const type = deskType(e.subagent_type)
  if (!type || !tierKey(type, tiers)) return null
  let file: Front = {}
  if (!e.model || !e.effort) {
    let read = fronts.get(type)
    if (!read) fronts.set(type, read = Promise.resolve().then(() => $.fs.read(`${$.plugin.root}/agents/${type}.md`)).then((t) => (typeof t === 'string' ? frontMatter(t) : {}), () => ({})))
    file = await read
  }
  return spawnDenial(e, file, tiers)
}

// Lead token cap guard (tokencap.mjs): only a lead spawn reads the cap file `desk status` writes; no file is no cap.
async function capCheck($: Engine, e: { subagent_type?: string, description: string }, scratch: string): Promise<string | null> {
  if (!scratch || !capGuarded(e.subagent_type)) return null
  return capDenial(await $.fs.read(`${scratch}/token-caps.json`), Date.now(), e.description)
}

// Review rebase guard (scripts/review-guard.mjs): only the review steps pay for the script; bare or prefixed, so not deskType.
async function reviewDenial($: Engine, e: { subagent_type?: string, prompt?: string }): Promise<string | null> {
  if (!REVIEW_STEPS.has(bareType(e.subagent_type))) return null
  const stdin = JSON.stringify({ cwd: await $.session.cwd(), tool_input: { subagent_type: e.subagent_type, prompt: e.prompt } })
  const p = await $.process.run(['node', `${$.plugin.root}/scripts/review-guard.mjs`], { cwd: await $.session.root(), stdin, timeoutMs: 5_000 })
  if (p.exitCode !== 0) return null
  return JSON.parse(p.stdout).hookSpecificOutput?.permissionDecisionReason ?? null
}

type ShellCall = { tool: string, command?: string, agentId?: string, run_in_background?: boolean }
type Stamp = { agent: string, rank: string, posts: number, since: string }
// Each loop's rank from its latest model request (turn.step), by subagent id; the main loop under MAIN.
type Ranks = Map<string | symbol, string>
const MAIN = Symbol('main')

// The verdict stamp's step before one shell call (verdictstamp.mjs): a deny, what to stamp after the call, or null.
// The denies have no try: they must not fail open. A failed lookup stamps nothing; the line keeps the CLI's agent, which does not count.
async function stampCheck($: Engine, e: ShellCall, ranks: Ranks): Promise<{ deny: string } | { unseen: true } | Stamp | null> {
  if (typeof e.command !== 'string') return null
  const command = e.command
  if (forged(command)) return { deny: FORGED }
  if (stampsRefused(command)) return { deny: STAMP_REFUSED }
  const merge = postsMerge(command), posts = names(command, e.tool)
  if (!merge && !posts) return null
  let agent: string | undefined
  try {
    agent = agentOf(e.agentId, e.agentId === undefined ? [] : await $.agent.list(), await $.env.get('AGENT_DESK_AGENT'))
  } catch {}
  if (merge && agent !== undefined && !counts(agent)) return { deny: mergeRefused(agent) }
  // Monitor and a background call answer before the command prints, so there is no marker to read.
  const background = e.tool === 'Monitor' || e.run_in_background === true
  if (merge && background) return { deny: BACKGROUND_MERGE }
  // A MERGE the word reader does not see as a post (`bash -c "./desk ..."`, a desk path in a variable) runs unstamped: say so.
  if (merge && !posts) return { unseen: true }
  if (!posts || agent === undefined || background) return null
  // The calling loop's own entry only: never a parent's, a child's or the newest one.
  const rank = ranks.get(e.agentId ?? MAIN) ?? ''
  try { return { agent, rank, posts, since: new Date(await $.clock.now()).toISOString() } } catch { return null }
}

// The ids the call printed: from the tool's stdout, the file a large output went to, then what the model read.
async function postedIds($: Engine, r: ToolCallResult, max: number): Promise<string[]> {
  const out = (typeof r.result === 'object' && r.result !== null ? r.result : {}) as { stdout?: unknown, persistedOutputPath?: unknown }
  const sources = [
    () => out.stdout,
    () => (typeof out.persistedOutputPath === 'string' ? $.fs.read(out.persistedOutputPath) : undefined),
    () => r.text,
    () => r.deny,
  ]
  for (const source of sources) {
    const text = await Promise.resolve().then(source).catch(() => undefined)
    const ids = typeof text === 'string' ? markers(text, max) : []
    if (ids.length) return ids
  }
  return []
}

// The step after the call: one `board stamp` child for every id, run as the calling agent at its rank ('' when unknown, so the
// session's own environment never reaches the child); the result goes back as it came.
async function stampAfter<R extends ToolCallResult>($: Engine, s: Stamp, r: R): Promise<R> {
  const ids = await postedIds($, r, s.posts)
  if (!ids.length) return r
  let stamped = false
  try {
    const p = await $.process.run(['node', `${$.plugin.root}/bin/desk.mjs`, 'board', 'stamp', ...ids, s.since], { cwd: await $.session.root(), env: { AGENT_DESK_AGENT: s.agent, AGENT_DESK_RANK: s.rank } })
    stamped = p.exitCode === 0
  } catch {}
  return stamped ? r : withNote(r)
}

// A deny has no context entries: the note joins its text.
function withNote<R extends ToolCallResult>(r: R, note = NOT_STAMPED): R {
  return (r.deny !== undefined ? { deny: `${r.deny}\n${note}` } : { ...r, context: [...(r.context ?? []), note] }) as R
}

// One handler for both shell tools.
async function stampCall($: Engine, e: ShellCall & { tool: 'Bash' | 'PowerShell' }, next: (e: never) => Promise<ToolCallResult>, ranks: Ranks): Promise<ToolCallResult> {
  const s = await stampCheck($, e, ranks)
  if (s && 'deny' in s) return s
  const r = await next(e as never)
  if (!s) return r
  return 'unseen' in s ? withNote(r, UNSEEN_MERGE) : stampAfter($, s, r)
}

export const register: Register = (on) => {
  // Prune: on automatic compaction, in the main session and in subagents, cut re-readable tool
  // output first and keep the conversation word for word. Manual /compact and small savings go to
  // the summary as before.
  // shortcut: a prune that still leaves the context over the window is followed by a summary on the
  // next compaction (already-cut outputs save nothing), not in the same one.
  on('session.compact', async ($, e, next) => {
    if (e.trigger !== 'auto') return next(e)
    let r: ReturnType<typeof prune>
    try { r = prune(e.messages) } catch { return next(e) } // a prune bug must never block compaction
    const saving = 1 - r.after / Math.max(1, r.before)
    if (saving < MIN_SAVING) return next(e)

    const result: SessionCompacted = { messages: r.messages }
    if (e.agentId === undefined) {
      const tokens = (await $.session.usage().catch(() => undefined))?.context.tokens
      if (tokens) {
        result.tokensBefore = tokens
        result.tokensAfter = Math.round(tokens * (1 - saving))
      }
      $.ui.toast(`agent-desk: tool output cut, context −${Math.round(saving * 100)}%, messages kept as written`)
    }
    return result
  })

  // Warm-hold: arms itself while this session has agents running, keeps the main cache warm with a
  // ping before the hour, and disarms when they finish (see warmhold.ts).
  // Outside a desk: no pane, no warm-hold, no edit guard. Prune and the meters stay: they are not desk rules.
  let hold = newHold(Date.now())
  let desk = false
  let suiteLines: string[] = []
  let tiers: Record<string, string> | null = null
  let scratch = ''
  const failed = new Set<string>() // shell guards that failed open and were logged this session (shellDenial)
  on('session.start', async ($, e, next) => {
    const r = await next(e)
    const found = await inDesk($)
    desk = found !== null
    suiteLines = found?.suiteLines ?? []
    tiers = found?.tiers ?? null
    scratch = found?.scratch ?? ''
    failed.clear()
    await startMeters($, desk, scratch)
    // /reload-plugins re-runs this in a live session: the last main request time, stored by the tick, survives it
    const keyOf = async () => `warm-last-main:${await Promise.resolve($.session.id()).catch(() => '')}` // the id changes on /clear, so the tick asks each time
    if (desk) {
      const stored = await Promise.resolve($.store.get(await keyOf())).catch(() => undefined)
      hold = newHold(await $.clock.now(), (await $.session.usage().catch(() => undefined))?.context.tokens ?? 0, typeof stored === 'number' ? stored : undefined)
    }
    let saved = 0
    $.clock.every(TICK, () => {
      void meter($).catch(() => {})
      if (!desk) return
      if (hold.lastMainAt !== saved && !hold.unknown) {
        const at = (saved = hold.lastMainAt)
        void keyOf().then((k) => $.store.set(k, at)).catch(() => {})
      }
      void tick(hold, {
        now: () => $.clock.now(),
        // shortcut: age is first-seen on the minute tick; switch to agent.spawn if AgentInfo never gains a start time
        active: async () => trackAgents($, (await $.agent.list()).filter((a) => ACTIVE.has(a.status)), await $.clock.now()),
        fork: (prompt) => $.model.fork({ prompt }),
        off: () => warmOff($),
        status: (why) => void setWhy($, why).catch(() => {}),
      }).catch(() => {})
    })
    void meter($).catch(() => {})
    // a surface already attached counts too: after /reload-plugins `attached` is reset and no attach fires again
    if (desk) await startPane($, e.isInteractive || attached || (await $.session.surfaces().catch(() => [])).length > 0).catch(() => {}) // the Desk pane (pane.tsx)
    return r
  })
  // session.end fires on a real end only, never on a reload, so the key survives exactly the reloads it is for
  on('session.end', async ($, e, next) => {
    await Promise.resolve($.store.delete(`warm-last-main:${e.sessionId}`)).catch(() => {})
    return next(e)
  })
  // The VS Code extension and the desktop app run the SDK (isInteractive false, no surface); the editor
  // attaches later. A surface attaching starts the pane too; a REPL that also gets a phone starts it once.
  // An attach that lands before session.start has found the desk is picked up by start via `attached`.
  let attached = false
  on('session.attach', async ($, e, next) => {
    const r = await next(e)
    attached = true
    if (desk) await startPane($, true).catch(() => {})
    return r
  })
  // Cold-cache guard: before the user's own send to a cold main cache, say what it rewrites (warn);
  // AGENT_DESK_COLD_GUARD=refuse drops the first such send instead. A cold write then arms warm-hold.
  // Redaction (redact.ts) runs first, everywhere: it is not a desk rule.
  on('prompt.submit', async ($, e0, next) => {
    let e = e0
    try { e = { ...e0, text: redactPrompt($, e0.text) } } catch {} // a redactor bug must never block a send
    if (!desk || e.origin.kind !== 'composer' || e.text.trimStart().startsWith('/')) return next(e)
    let c: ReturnType<typeof coldSend> = null
    try {
      const ctx = (await $.session.usage()).context.tokens ?? 0
      c = coldSend(hold, await $.clock.now(), ctx, (await $.env.get('AGENT_DESK_COLD_GUARD')) === 'refuse', await warmOff($))
    } catch {} // a guard bug must never block a send
    if (c?.drop) return { drop: `agent-desk: ${c.text}` }
    if (c) $.ui.log(`agent-desk: ${c.text}`)
    return next(e)
  })
  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId !== undefined) return r // a subagent's turn reads the same windows, another cache
    if (e.usage) addTurn(e.usage)
    await meter($).catch(() => {})
    if (desk && e.usage) {
      try {
        const ctx = (await $.session.usage()).context.tokens ?? 0
        if (mainTurn(hold, await $.clock.now(), e.usage.cache_creation_input_tokens, e.usage.cache_read_input_tokens, ctx)) {
          if (await warmOff($)) hold.armedUntil = 0 // keep-warm is off: the clock ran, nothing arms
          else $.ui.log(`agent-desk: cold write of ~${Math.round(e.usage.cache_creation_input_tokens / 1e3)}k tokens; warm-hold armed for ${AUTO_WARM / 3600e3}h`)
        }
      } catch {}
    }
    return r
  })
  // The verdict stamp's rank: each loop's latest request, recorded before it goes out; a bad record never fails the request.
  const ranks: Ranks = new Map()
  on('turn.step', async function* ($, e, next) {
    try { ranks.set(e.agentId ?? MAIN, rankOf(e.model, e.effort)) } catch {}
    if (!e.agentId) mainRequest(hold, await $.clock.now())
    yield* next(e)
  })

  // Output style: the engine has no getter, only the compose input; record it for the pane's Style row, change nothing.
  on('prompt.compose', async ($, e, next) => {
    const r = await next(e)
    try {
      if (desk && !e.traits.some((t) => t === 'teammate' || t === 'analysis')) {
        await recordStyle($, e.outputStyle?.name ?? null)
      }
    } catch {}
    return r
  })

  // Verdict stamp: the command runs as written; after a `board post` the plugin stamps the lines it printed with the
  // calling agent (`board stamp`). Monitor only gets the denies: it answers before the command prints.
  // One unmatched tool.call per module is redact's, so each tool with a shell command gets its own.
  on('tool.call', { tool: 'Bash' }, ($, e, next) => stampCall($, e, next, ranks))
  on('tool.call', { tool: 'PowerShell' }, ($, e, next) => stampCall($, e, next, ranks))
  on('tool.call', { tool: 'Monitor' }, async ($, e, next) => {
    const s = await stampCheck($, e, ranks)
    return s && 'deny' in s ? s : next(e)
  })

  // Shell guards (shellDenial: edit, merge, suite, review wait) on Bash, PowerShell (the main shell on Windows) and
  // Monitor, which runs its command in a shell and is read as Bash. A Monitor with no command string passes.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const why = await shellDenial($, 'Bash', e.command, desk, suiteLines, e.agentId, failed)
    return why ? { deny: why } : next(e)
  })
  on('tool.call', { tool: 'PowerShell' }, async ($, e, next) => {
    const why = await shellDenial($, 'PowerShell', e.command, desk, suiteLines, e.agentId, failed)
    return why ? { deny: why } : next(e)
  })
  on('tool.call', { tool: 'Monitor' }, async ($, e, next) => {
    const why = typeof e.command === 'string' ? await shellDenial($, 'Bash', e.command, desk, suiteLines, e.agentId, failed) : null
    return why ? { deny: why } : next(e)
  })
  on('tool.check', { tool: ['Bash', 'PowerShell', 'Monitor', 'Edit', 'Write', 'MultiEdit'] }, ($, e, next) => (desk ? decideCheck($, e, next) : next(e)))
  // Spawn tier guard (an agent-desk spawn below its settings tier), then the lead token cap guard (a lead at the day cap or its todo's
  // cap), then the review rebase guard (a review spawn on a worktree behind its base), in a desk only. Each fails open on its own:
  // a guard bug must never block a spawn or hide a tier deny.
  const fronts = new Map<string, Promise<Front>>()
  on('tool.call', { tool: 'Agent' }, async ($, e, next) => {
    const why = desk
      ? (await spawnCheck($, e, tiers, fronts).catch(() => null)) ?? (await capCheck($, e, scratch).catch(() => null)) ?? (await reviewDenial($, e).catch(() => null))
      : null
    return why ? { deny: why } : next(e)
  })

  registerPane(on)
  registerRedact(on)
}
