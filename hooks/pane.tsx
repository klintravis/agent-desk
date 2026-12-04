import { atom, read, update } from 'claude-code'
import type { EngineInterface as Engine, On } from 'claude-code'

import type { AgentRow, DeskMeters, DeskStatus, WarmState } from '../types'
import { bar, cacheLine, ctxLine, CTX_HINT, line, paint } from './meters'
import { durationOf, quotaLine } from './quota'
import { scrub } from './redact'
import type { Tone } from './statusrules.mjs'
import { viewModel } from './viewmodel.mjs'
// The desk pane: session rows, then `desk status` (--json), refreshed every minute and when a local file changes, beside the chat in
// interactive sessions, or once a surface attaches. The band above the prompt counts the owner decisions in that same status and
// warns near a full context (any session); /decide and the Decide Button run `desk decide`.
// The CLI is this plugin's own bin/desk.mjs; it finds the desk by DESK_HOME (desk sync sets it in each
// checkout's settings) or by walking up from the session's folder to desk.config.json.
const PANE = 'desk-status'
const EVERY = 60_000 // status calls gh; once a minute is plenty
export const LOOK_EVERY = 2_000 // three stats; a change runs `status --cached`, which does not call gh
// A declaration, not an arrow: the engine follows $ across a call only into a function declaration.
function desk($: Engine) { return `${$.plugin.root}/bin/desk.mjs` }
let home = ''
// `desk home --json` exits 0 only inside a desk (DESK_HOME, or desk.config.json at or above the session's folder), and then names the desk, its scratch folder and the repos' check lines.
// Output that is not JSON on exit 0 is a desk with no scratch and no lines; null is no desk.
export async function inDesk($: Engine): Promise<{ scratch: string, suiteLines: string[], tiers: Record<string, string> | null } | null> {
  return $.process.run(['node', desk($), 'home', '--json'], { timeoutMs: 15_000 }).then((p) => {
    if (p.exitCode !== 0) return null
    let a: { home?: unknown, scratch?: unknown, suiteLines?: unknown, tiers?: unknown } = {}
    try { a = JSON.parse(p.stdout) } catch {}
    home = typeof a.home === 'string' ? a.home : ''
    const t = a.tiers, tiers = typeof t === 'object' && t !== null && !Array.isArray(t) && Object.values(t).every((v) => typeof v === 'string') ? t as Record<string, string> : null
    return { scratch: typeof a.scratch === 'string' ? a.scratch : '', suiteLines: Array.isArray(a.suiteLines) ? a.suiteLines.filter((l): l is string => typeof l === 'string') : [], tiers }
  }, () => null)
}
const status = atom({ plugin: 'agent-desk', key: 'status' } as const, null, { shape: 'status-4' })
const err = atom({ plugin: 'agent-desk', key: 'err' } as const, '', { shape: 'err-1' })
// The session's meters as numbers: every surface formats them (status line, band, pane).
const meters = atom({ plugin: 'agent-desk', key: 'meters' } as const, {}, { shape: 'meters-2' })
// Session state, never $.store: keep-warm off must not outlive the session. Only the Warm Button writes `off`.
const warm = atom({ plugin: 'agent-desk', key: 'warm' } as const, { off: false }, { shape: 'warm-1' })
const style = atom({ plugin: 'agent-desk', key: 'style' } as const, null, { shape: 'style-1' })
const agents = atom({ plugin: 'agent-desk', key: 'agents' } as const, [], { shape: 'agents-1' })
// The folded sections the owner unfolded (`todos`, `meters`); everything else is always drawn.
const open = atom({ plugin: 'agent-desk', key: 'open' } as const, [], { shape: 'open-1' })
// Unchecked row ids per preview decision id: every row starts checked, a new row starts checked, a gone id is ignored.
const unpicked = atom({ plugin: 'agent-desk', key: 'unpicked' } as const, {}, { shape: 'unpicked-1' })
export async function showMeters($: Engine, m: DeskMeters) {
  await update($, meters, () => m)
}
// The engine's state scan reads atoms only from the file that declares them, so register.ts goes through these.
export async function warmOff($: Engine) { return (await read($, warm)).off }
export async function setWhy($: Engine, why: string | undefined) { await update($, warm, (w) => (w.why === why ? w : { ...w, why })) }
export async function recordStyle($: Engine, name: string | null) { if (name !== (await read($, style))) await update($, style, () => name) }
// Live agents with the time the minute tick first saw each; returns the count.
export async function trackAgents($: Engine, live: readonly { id: string; type: string; description: string; status: string }[], now: number) {
  const prev = new Map((await read($, agents)).map((a) => [a.id, a.since]))
  await update($, agents, () => live.map((a) => ({ id: a.id, type: a.type, description: a.description, status: a.status, since: prev.get(a.id) ?? now })))
  return live.length
}

// Size and mtime: on NTFS the mtime alone missed back-to-back appends. A missing file or a refused path stays one value: the minute run still comes.
async function localStamp($: Engine) {
  let stamp = ''
  if (home) for (const f of ['todo.jsonl', 'board.jsonl', 'decisions.jsonl']) stamp += await $.fs.stat(`${home}/${f}`).then((s) => `${s.size}:${s.mtimeMs},`, () => '-,')
  return stamp
}

// One run at a time, so a slow gh cannot stack runs up. `again`: null none asked; else whether all that were asked can use gh's last answers.
let busy = false, again: boolean | null = null, stamped = ''
async function refresh($: Engine, cached = false) {
  if (busy) { again = (again ?? true) && cached; return }
  busy = true
  try {
    stamped = await localStamp($) // before the run: a write during it is seen by the next look
    const p = await $.process.run(['node', desk($), 'status', ...(cached ? ['--cached'] : []), '--json'], { timeoutMs: 45_000 }).catch((e) => ({ stdout: '', stderr: `desk status failed: ${e}` }))
    let s: DeskStatus | undefined, bad = ''
    try { s = JSON.parse(p.stdout) } catch (e) { bad = p.stderr || `desk status failed: ${e}` }
    if (s) {
      await update($, status, () => s)
      line.flag = s.decisions.length
      paint($)
    }
    await update($, err, () => bad)
  } finally {
    busy = false
    if (again !== null) { const next = again; again = null; void refresh($, next).catch(() => {}) }
  }
}

async function look($: Engine) {
  if (home && !busy && (await localStamp($)) !== stamped) await refresh($, true)
}

// Called from register's session.start hook (interactive) or, once a surface attaches, its session.attach hook.
// Idempotent: session.start (interactive) and session.attach (SDK hosts: VS Code, desktop) may both call it.
let started = false
export async function startPane($: Engine, isInteractive: boolean | undefined) {
  if (!isInteractive || started) return
  started = true
  await $.command.register({ name: 'desk', description: 'Open the desk status pane (desk status)' }).catch(() => {})
  await $.command.register({ name: 'decide', description: 'Owner decisions one at a time; /decide T-n <ruling> records one; /decide --list [n] lists rulings', argumentHint: '[T-n <ruling> | T-n --pick <n> | --list [n]]' }).catch(() => {})
  $.clock.every(EVERY, () => void refresh($).catch(() => {}))
  $.clock.every(LOOK_EVERY, () => void look($).catch(() => {})) // a reload of the plugin cancels both timers
  void refresh($).catch(() => {})
  void $.ui.open({ id: PANE, title: 'Desk' }).catch(() => {})
}

// `/decide` and a press both come here: $.command.run skips the calling plugin's own hook, so a press cannot go through it.
async function runDecide($: Engine, argv: string[]) {
  const r = await $.process.run(['node', desk($), 'decide', ...argv], { timeoutMs: 30_000 })
    .then((p) => ({ ok: p.exitCode === 0, text: (p.stdout || p.stderr).trim() }), (err) => ({ ok: false, text: `desk decide failed: ${err}` }))
  if (/^T-\d+$/.test(argv[0] ?? '')) void refresh($, true).catch(() => {}) // the band drops the decision now, not at the next minute
  return r
}

// A typed line: the ruling is one argument, and text starting with the flag splits so the CLI reads it and refuses a bad value. A clicked label never comes here.
const typedArgs = (args: string) => {
  const m = /^(T-\d+)\s+([\s\S]+)$/.exec(args)
  if (!m) return args.split(/\s+/).filter(Boolean)
  // m[1] and m[2] are mandatory groups of the regex.
  return /^--(pick|rows)(\s|$)/.test(m[2]!) ? [m[1]!, ...m[2]!.split(/\s+/)] : [m[1]!, m[2]!]
}

// `desk decide --json [T-n]`: the first waiting decision (or T-n), or null.
type Decision = { id: string; title: string; context: string | null; options: { label: string; why?: string }[]; preview?: { id: string }[] }

// $.ui.ask takes labels only, so each option's why sits in this text. The marker sits here too: on a label it would be recorded with the ruling.
const decisionLines = (d: Decision) => [
  `${d.id}: ${d.title}`,
  ...(d.context ? [d.context] : []),
  ...d.options.map((o, i) => `${i ? 'Or' : 'Recommended'}: ${o.label}${o.why ? ` - ${o.why}` : ''}`),
].join('\n')

// A Decide press walks the waiting decisions in the engine's dialog and records each answer: a picked label as it is, text typed under Other after redaction, on one line, cut to 1000 characters. The id is the one
// `desk decide --json` gave, so a ruling lands on the question the owner read, not one drawn a minute ago.
// The dialog takes 2-4 options and pads fewer with Yes/No, which would record `Yes`: the others get the toast and `/decide T-n `.
// shortcut: a dialog the engine never settles keeps the guard set until the mod reloads; add a timeout if a live press shows that.
let walking = false
// quiet: a typed /decide, where the owner closing the dialog is an answer of its own and not worth a toast.
// first: the decision whose `Other…` was pressed; the walk starts there (`desk decide --json T-n`) and goes on with the rest.
// parsed: a decision the caller just read (a typed /decide); the first step uses it and asks nothing.
async function ask($: Engine, quiet = false, first?: string, parsed?: Decision) {
  if (walking) return
  walking = true
  try {
    for (;;) {
      let d: Decision | null
      if (parsed) {
        d = parsed
        parsed = undefined
      } else {
        // The pressed decision first (null once ruled since the pane drew it), then the first waiting one.
        let r = await runDecide($, first ? ['--json', first] : ['--json'])
        if (first && r.ok && r.text === 'null') r = await runDecide($, ['--json'])
        if (!r.ok || !r.text) { if (r.text) $.ui.toast(r.text, { timeoutMs: 30_000 }); return }
        d = JSON.parse(r.text) as Decision | null
      }
      first = undefined
      if (!d) { $.ui.toast('No owner decisions waiting.', { timeoutMs: 30_000 }); return }
      if (d.options.length < 2 || d.options.length > 4 || d.preview?.length) {
        $.ui.toast(`${decisionLines(d)}\n${d.preview?.length ? `${d.preview.length} rows: check them in the Desk pane checklist.\n` : ''}Answer: /decide ${d.id} <ruling>`, { timeoutMs: 30_000 })
        await $.prompt.read().then((p) => (p.text.trim() ? undefined : $.prompt.fill({ text: `/decide ${d.id} ` }))).catch(() => {})
        return
      }
      // AskOptions has labels only, no per-option description, so the whys stay in the question text.
      const answer = await $.ui.ask(`${decisionLines(d)}\nYour ruling?`, { options: d.options.map((o) => o.label), header: 'Decision' })
        .catch((e) => { if (quiet) return undefined; throw e })
      if (answer === undefined) return
      // scrub: typed text passes no redaction hook on the way to decisions.jsonl. A picked label is recorded as it is, and the CLI refuses a secret in it.
      const picked = d.options.some((o) => o.label === answer)
      const ruling = picked ? answer : scrub(answer)
      const done = await runDecide($, [d.id, ruling])
      if (!done.ok) { $.ui.toast(done.text, { timeoutMs: 30_000 }); return }
      // Only once recorded; the toast names neither the typed text nor what was masked.
      if (ruling !== answer) $.ui.toast('Your answer held a secret or personal detail: it was masked in the record.', { timeoutMs: 30_000 })
    }
  } catch (e) {
    $.ui.toast((e as Error)?.message ?? String(e), { timeoutMs: 30_000 })
  } finally {
    walking = false
  }
}
const ago = (now: number, ts: number | string) => durationOf(Math.max(0, now - (typeof ts === 'string' ? Date.parse(ts) : ts)))
const ctxColor = (pct: number) => (pct >= CTX_HINT ? 'red' : pct >= 60 ? 'orange' : 'green')
// What a row names, so a scan finds it; a theme key, so it reads on light and dark. Status keeps red, orange and green.
const ACCENT = 'suggestion'
const TONE = { err: 'red', warn: 'orange', ok: 'green', info: ACCENT } as const
export const quotaColor = (q: NonNullable<DeskMeters['quota']>) => ctxColor(Math.max(0, ...q.rows.map((r) => r.pct)))

export function registerPane(on: On) {
  on('command.run', { command: 'desk' }, async ($) => {
    await $.ui.open({ id: PANE, title: 'Desk' })
    return { text: 'Desk pane opened.' }
  })

  // `/decide` walks the waiting decisions in the dialog, as the Decide Button does; `/decide T-n <ruling>` records one (the ruling is one argv element), `/decide T-n --pick <n>` picks one.
  // $.ui.ask rejects alike when dismissed and in a -p run, so "a dialog is possible" is asked of $.session.surfaces() (empty in -p): none, or
  // a failing call, gets the old text. The walk is not awaited: the turn waits on this hook, and the dialog waits on the owner.
  // Only a decision the dialog can take opens it; none waiting, or 1 or 5+ options, stay on screen as text. A rule denying the
  // dialog also reads as a dismissal, so the line names the way out.
  on('command.run', { command: 'decide' }, async ($, e) => {
    const args = (e.args ?? '').trim()
    if (!args && (await $.session.surfaces().catch(() => [])).length) {
      const next = await runDecide($, ['--json'])
      let d: Decision | null = null
      try {
        d = JSON.parse(next.text) as Decision | null
      } catch { /* an older CLI's refusal: the text below */ }
      const n = d?.preview?.length ? 0 : d?.options.length ?? 0 // a checklist is answered in the pane, not the dialog
      if (d && next.ok && n >= 2 && n <= 4) {
        void ask($, true, undefined, d).catch(() => {})
        return { text: 'Decisions: answer in the dialog. If none opens, use /decide T-n <ruling> or desk decide.' }
      }
    }
    return { text: (await runDecide($, typedArgs(args))).text }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    // isCollapsed is newer than some hosts' types file; absent there, the band simply never hands on early
    if ((e.props as { isCollapsed?: boolean }).isCollapsed) return next(e)
    const n = (await read($, status))?.decisions?.length ?? 0
    const ctx = (await read($, meters)).ctx
    const near = !!ctx && ctx.pct >= CTX_HINT
    if (e.props.hasSurvey || (!n && !near)) return next(e)
    const { Box, Button, Text } = $.ui.resolve(e)
    return (
      <Box flexDirection="column">
        {n > 0 && (
          <Box>
            <Text color="yellow" bold>⚑ {n} decision{n === 1 ? '' : 's'} waiting </Text>
            <Button key="decide" variant="primary" onPress={() => void ask($).catch(() => {})}>{`Decide (${n})`}</Button>
          </Box>
        )}
        {near && <Text color="red">ctx {bar(ctx.pct, 8)} {ctx.pct}%  near full: handoff or /compact</Text>}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const s = await read($, status)
    const bad = await read($, err)
    const m = await read($, meters)
    const w: WarmState = await read($, warm)
    const style_ = await read($, style)
    const ag: AgentRow[] = await read($, agents)
    const unfolded = await read($, open)
    const off = await read($, unpicked)
    const now = await $.clock.now()
    const cols = e.props.bodyColumns
    const me = await $.session.id().catch(() => '')
    const v = s && viewModel(s)
    // mono: the padded labels only line up in a fixed-width face, and an editor's pane is not one by default.
    const row = (label: string, ...kids: unknown[]) => <Box key={label}><Text dimColor mono>{label.padEnd(9)}</Text>{kids as never}</Box>
    const section = (title: string, kids: unknown) => <Box key={title} flexDirection="column" marginTop={1}><Text size="heading" weight="semibold">{title}</Text>{kids as never}</Box>
    const fold = (id: string, label: string, ...beside: unknown[]) => (
      <Box key={id} gap={1}>
        <Button key={id} dimColor onPress={() => void update($, open, (o) => (o.includes(id) ? o.filter((x) => x !== id) : [...o, id])).catch(() => {})}>{`${unfolded.includes(id) ? '▾' : '▸'} ${label}`}</Button>
        {beside as never}
      </Box>
    )
    const none = (what = 'none') => <Text dimColor>{what}</Text>
    const pill = (p: { tone: Tone; text: string }, i: number) => <Box key={String(i)} backgroundColor={TONE[p.tone]} paddingX={1}><Text color="inverseText">{p.text}</Text></Box>
    // The id row of a todo: id + summary and one optional label. The head is what gets cut; the label keeps its width unless it alone is
    // wider than the pane (the indent takes 4 columns, the gap 1).
    const oneRow = (x: { id: string; about: string; state?: string; next?: string }, label = '', slugged = false) => (
      <Box key={x.id} flexDirection="column">
        <Box gap={1}>
          <Box flexShrink={1}><Text weight="medium" wrap="truncate-end"><Text color={ACCENT}>{x.id}</Text> {x.about}</Text></Box>
          {label ? <Box flexShrink={label.length + 5 <= cols ? 0 : 1}><Text {...(slugged ? { color: ACCENT } : { dimColor: true })} size="footnote" wrap="truncate-end">{label}</Text></Box> : null}
        </Box>
        {x.state ? <Text dimColor size="footnote" wrap="truncate-end">state: {x.state}</Text> : null}
        {x.next ? <Text size="footnote" wrap="truncate-end">next: {x.next}</Text> : null}
      </Box>
    )
    // Pressing writes the toggle, then repaints the status line's warm slot; a press is not a render.
    const flip = () => void update($, warm, (x) => ({ ...x, off: !x.off })).then(async () => { line.off = await warmOff($); paint($) }).catch(() => {})
    const why = w.off ? 'off for this session' : w.why?.replace(/^warm-hold: /, '') || 'idle'
    // The drawn label, as the dialog records one; shares the dialog's guard, so two presses never start two decides.
    const run = (argv: string[]) => {
      if (walking) return
      walking = true
      void runDecide($, argv).then((r) => { if (!r.ok) $.ui.toast(r.text, { timeoutMs: 30_000 }) }).catch(() => {}).finally(() => { walking = false })
    }
    const pick = (id: string, label: string) => run([id, label])
    // A preview decision: the rows as toggles, and option 1 as one Confirm for the checked ones. The CLI refuses anything else.
    const checklist = (d: NonNullable<typeof v>['decisions'][number], why?: string) => {
      const rows = d.preview ?? []
      const chosen = rows.filter((r) => !off[d.id]?.includes(r.id)).map((r) => r.id)
      return (
        <Box key={`rows-${d.id}`} flexDirection="column">
          {rows.map((r) => (
            <Box key={r.id}>
              <Button key={`row-${d.id}-${r.id}`} onPress={() => void update($, unpicked, (u) => ({ ...u, [d.id]: u[d.id]?.includes(r.id) ? u[d.id]!.filter((x) => x !== r.id) : [...(u[d.id] ?? []), r.id] })).catch(() => {})}>{`${chosen.includes(r.id) ? '☑' : '☐'} ${r.id} `}<Text dimColor size="footnote">{r.line}</Text></Button>
            </Box>
          ))}
          <Box gap={1}>
            <Button key={`confirm-${d.id}`} variant="primary" {...(chosen.length ? {} : { dimColor: true })} onPress={() => void read($, unpicked).then((u) => {
              const ids = rows.filter((r) => !u[d.id]?.includes(r.id)).map((r) => r.id)
              if (ids.length) run([d.id, '--rows', ids.join(','), '--pick', '1'])
            }).catch(() => {})}>{`Confirm (${chosen.length} of ${rows.length})`}</Button>
            {why ? <Text dimColor size="footnote" wrap="truncate-end">{why}</Text> : null}
          </Box>
        </Box>
      )
    }
    return (
      <Box flexDirection="column">
        <Box gap={1}>
          <Box flexDirection="column" flexShrink={1}>
            {v?.trunk.map((t) => (
              <Box key={t.id} gap={1}>
                <Text wrap="truncate-end">{t.id} {t.branch} @{t.sha ?? '?'}</Text>
                {t.ci ? pill({ tone: t.ci.tone, text: `CI ${t.ci.word}` }, 0) : null}
              </Box>
            ))}
            {v?.kit ? <Text {...(s?.version?.outdated ? { color: 'orange' } : { dimColor: true })}>{v.kit}</Text> : null}
          </Box>
          <Button key="refresh" onPress={() => void refresh($).catch(() => {})}>Refresh</Button>
        </Box>
        {!s && <Text dimColor>{bad || 'Loading desk status…'}</Text>}
        {s && bad && <Text dimColor>stale: last status kept, refresh failed</Text>}
        {v?.warnings.map((x, i) => <Text key={String(i)} color="orange">{x}</Text>)}
        {v && (v.attention.clear
          ? <Box marginTop={1}><Text color="green" weight="medium">✓ All clear</Text></Box>
          : <Box marginTop={1} gap={1} flexWrap="wrap">
            <Text color="orange" weight="medium">▲ Needs you:</Text>
            {v.attention.items.flatMap((i, n) => [
              ...(n ? [<Text key={`sep-${i.text}`} dimColor>·</Text>] : []),
              <Text key={i.text} color={TONE[i.tone]} weight="medium">{i.label}</Text>,
            ])}
          </Box>)}
        {v && section('Decisions', v.decisions.length ? <Box flexDirection="column" gap={1}>{v.decisions.map((d) => (
          <Box key={d.id} flexDirection="column">
            <Text color="yellow">{d.id} {d.title}</Text>
            {d.context ? <Text dimColor size="footnote">{d.context}</Text> : null}
            {d.preview?.length ? checklist(d, d.options[0]?.why) : null}
            {(d.preview?.length ? d.options.slice(1) : d.options).map((o, i) => (
              <Box key={String(i)} gap={1}>
                <Button key={`pick-${d.id}-${i + 1 + (d.preview?.length ? 1 : 0)}`} {...(o.recommended ? { variant: 'primary' as const } : {})} onPress={() => pick(d.id, o.label)}>{o.recommended ? `${o.label} ★` : o.label}</Button>
                {o.why ? <Text dimColor size="footnote" wrap="truncate-end">{o.why}</Text> : null}
              </Box>
            ))}
            <Box><Button key={`other-${d.id}`} dimColor onPress={() => void ask($, false, d.id).catch(() => {})}>Other…</Button></Box>
          </Box>
        ))}</Box> : none('No decisions waiting'))}
        {v && section('Branches', <Box flexDirection="column">{v.branches.length ? <Box flexDirection="column" gap={1}>{v.branches.map((g) => (
          <Box key={g.id} flexDirection="column">
            <Text dimColor size="footnote">{g.title}</Text>
            {g.rows.map((b) => (
              <Box key={b.slug} flexDirection="column">
                <Box gap={1} flexWrap="wrap">
                  <Text weight="medium" color={ACCENT}>{b.slug}</Text>
                  {(b.pills.length ? b.pills : [{ tone: b.tone, text: b.word }]).map(pill)}
                  {b.who ? <Text dimColor>{b.who}</Text> : null}
                  {b.head ? <Text dimColor mono>{b.head}</Text> : null}
                </Box>
                {b.todos.map((x) => <Box key={x.id} paddingLeft={2}>{oneRow(x)}</Box>)}
              </Box>
            ))}
          </Box>
        ))}</Box> : none()}
          {v.teammates && (v.teammates.rows.length ? <Box flexDirection="column">
            {fold('teammates', `Teammate PRs ${v.teammates.rows.length + v.teammates.more}`)}
            {unfolded.includes('teammates') && v.teammates.rows.map((t, i) => <Text key={String(i)} color={TONE[t.tone]} wrap="truncate-end">{t.text}</Text>)}
            {unfolded.includes('teammates') && v.teammates.more ? <Text dimColor>+{v.teammates.more} more</Text> : null}
          </Box> : <Text dimColor>Teammate PRs: none</Text>)}
        </Box>)}
        {v && section('Sessions', <Box flexDirection="column">
          {!v.sessions ? none('unavailable') : v.sessions.rows.length ? v.sessions.rows.map((x) => (
            <Box key={x.id} gap={1}>
              <Box flexShrink={1}><Text wrap="truncate-end"><Text color={ACCENT}>●</Text> {x.title}{x.agents ? ` · ${x.agents} agent${x.agents === 1 ? '' : 's'}` : ''}</Text></Box>
              {x.state ? <Box flexShrink={0}><Text color={x.tone && TONE[x.tone]}>{x.state}</Text></Box> : null}
              {me.startsWith(x.id) ? <Box flexShrink={0}><Text color={ACCENT} size="footnote">this session</Text></Box> : null}
            </Box>
          )) : none()}
          {v.sessions?.more ? <Text dimColor>+{v.sessions.more} more</Text> : null}
          {ag.map((a) => <Text key={a.id}><Text color={ACCENT}>{a.type}</Text> · {a.description} · {ago(now, a.since)}</Text>)}
        </Box>)}
        {v && s && <Box marginTop={1} flexDirection="column">
          {fold('todos', `Todos ${v.todoCount}`)}
          {unfolded.includes('todos') && (!s.todos ? none('unavailable') : v.todoGroups.length ? <Box flexDirection="column" gap={1}>{v.todoGroups.map((g) => (
            <Box key={g.area} flexDirection="column">
              <Text dimColor size="footnote">{g.area}</Text>
              {g.rows.map((x) => <Box key={x.id} paddingLeft={2}>{oneRow(x, x.label, x.label.includes('wt:'))}</Box>)}
              {g.more ? <Text dimColor>+{g.more} more</Text> : null}
            </Box>
          ))}</Box> : none('No open todos'))}
        </Box>}
        <Box marginTop={1} flexDirection="column">
          {fold('meters', 'Meters', v ? <Text dimColor wrap="truncate-end">{v.meters.tokens}</Text> : null)}
          {unfolded.includes('meters') && (
            <Box flexDirection="column">
              {m.ctx && row('Context', <Text tabular color={ctxColor(m.ctx.pct)}>{ctxLine(m.ctx)}</Text>)}
              {m.quota && row('Quota', <Text tabular color={quotaColor(m.quota)}>{quotaLine(m.quota)}</Text>)}
              {m.cache !== undefined
                ? row('Cache', <Text tabular>{cacheLine(m.cache)}</Text>, <Text dimColor> · style </Text>, <Text wrap="truncate-end">{style_ ?? 'default'}</Text>)
                : row('Style', <Text wrap="truncate-end">{style_ ?? 'default'}</Text>)}
              {row('Warm', <Button key="warm" onPress={flip}>{w.off ? 'off' : 'auto'}</Button>, <Text {...(w.off ? { color: 'orange' } : { dimColor: true })}> {why}</Text>)}
              {v && row('Roots', v.meters.roots.length ? <Box flexDirection="column" flexShrink={1}>{v.meters.roots.map((l) => <Text key={l} dimColor wrap="truncate-end">{l}</Text>)}</Box> : none())}
              {v && row('Overlaps', v.meters.overlaps === null ? none('unavailable') : v.meters.overlaps.length ? <Box flexDirection="column" flexShrink={1}>{[
                ...v.meters.overlaps.slice(0, 3).map((o) => <Text key={o.file} color="orange" wrap="truncate-end">{o.file} · {o.n} branches</Text>),
                ...(v.meters.overlaps.length > 3 ? [<Text key="more" dimColor>+{v.meters.overlaps.length - 3} more</Text>] : []),
              ]}</Box> : none())}
              {v?.meters.checks && row('Checks', v.meters.checks.slots.length || v.meters.checks.waiting ? <Box flexDirection="column" flexShrink={1}>{[
                ...v.meters.checks.slots.map((l, i) => <Text key={`slot-${i}`} wrap="truncate-end">{l}</Text>),
                ...(v.meters.checks.waiting ? [<Text key="waiting" dimColor>{v.meters.checks.waiting} waiting</Text>] : []),
              ]}</Box> : none())}
            </Box>
          )}
        </Box>
        {v && <Box marginTop={1}><Text dimColor size="caption">{v.asOf}</Text></Box>}
      </Box>
    )
  })
}
