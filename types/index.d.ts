/** `desk status --json` (schemas/desk-status.schema.json), the object the Desk pane and the band read. */
export type DeskStatus = {
  v: 2
  at: string
  decisions: { id: string; title: string; context?: string | null; options?: { label: string; why?: string }[]; preview?: { id: string; kind: string; title: string; parent?: string; labels?: string[] }[] }[]
  active: { id: string; title: string; status: string; [k: string]: unknown }[]
  /** Open, blocked and active todos except an active one on a branch or claim (that one is in Work); active first, then by priority; never owner decisions, nor ideas or debt unless active. */
  todos?: { id: string; title: string; status: string; [k: string]: unknown }[]
  /** Open todos by kind, owner area left out; absent from an older CLI (`measure` too). */
  counts?: { work: number; watch: number; measure?: number; parked: number }
  claims: { slug: string; from: string; ts: string; last: string | null }[]
  sessions: { session: string; title?: string; slug?: string; idle?: string | null; waiting?: { type: string; at: string }; agents: { type: string; about: string }[] }[] | null
  roots: { id: string; kind: string; path: string; gh?: string; defaultBranch?: string; merge?: 'direct' | 'review'; sha?: string; ci?: string; noCheck?: true }[]
  branches: { slug: string; head: string; ci: string; state: string; verdictOld?: true; verdict: string | null; behind: { base: string; n: number } | null; pr?: { number: number; state: string; url: string; stale?: boolean } }[]
  prs: { slug: string; number: number; decision: string; comments: number; unresolved: number; sinceHead: number }[] | null
  teammatePrs: { repo: string; number: number; author: string; title: string; ci: 'success' | 'failure' | 'error' | 'pending' | 'expected' | 'none'; draft: boolean }[] | null
  overlaps: string[] | null
  /** Each open stack PR with its member slugs; absent when none. */
  stackPrs?: { repo: string; number: number; decision: string; ci: 'success' | 'failure' | 'error' | 'pending' | 'expected' | 'none'; members: string[] }[]
  /** Absent from an older CLI. */
  disk?: { path: string; free: number; floor: number } | null;
  checks?: { slots: { slot: number | 'fast'; slug: string; sha: string; kind: string; since: number; progress?: { step: string | null; done: number; failed: number; firstFail: string | null; expectedMin?: number; etaMin?: number } | null }[]; waiting: { slug: string; since: number; sha?: string; kind?: string }[] }
  tokens: { calls: number; fresh: number; cached: number; out: number } | null
  /** The active user layer: tasks below the shared value and values of the user file a floor raised; null when none is active. */
  user: {
    file: string
    below: { task: string; model: string; effort: string; shared: { model: string; effort: string } }[]
    raised: { task: string; model: string; effort: string; replaced: { model?: string; effort?: string } }[]
  } | null
  /** The plugin's plan-quota reading, the 5h row else the 7d row (percent used, reset time as the engine gave it) while under 5 hours old and not reset; null otherwise. Absent from an older CLI. */
  quota?: { window?: '5h' | '7d'; pct: number; resetsAt: string | null; atMs: number } | null
  /** The kit installed in the desk and the newest public release (no v); outdated only when latest is newer. */
  version: { kit: string; latest: string | null; outdated?: true }
  /** Why the screen is partial: the refusal when desk.config.json is refused. Absent when there is none. */
  warnings?: string[]
  /** The text screen, byte for byte what `desk status` prints. */
  text: string
}
/** The session's meters as numbers; each surface formats them (status line, band, pane). */
export type DeskMeters = {
  ctx?: { pct: number; tokens: number; window: number }
  /** Cache hit, whole percent. */
  cache?: number
  quota?: { rows: { name: string; pct: number; until: number | null }[]; tail: string }
}
/** Keep-warm for this session: `off` is the toggle (auto when false), `why` warm-hold's own state text. */
export type WarmState = { off: boolean; why?: string }
/** A running or pending agent; `since` is when the minute tick first saw it. */
export type AgentRow = { id: string; type: string; description: string; status: string; since: number }

declare module 'claude-code' {
  interface PluginState {
    'agent-desk': {
      status: Shaped<DeskStatus | null>
      /** The last failed `desk status --json` run, else ''. */
      err: Shaped<string>
      meters: Shaped<DeskMeters>
      warm: Shaped<WarmState>
      /** The output style's name; null for the default. */
      style: Shaped<string | null>
      agents: Shaped<AgentRow[]>
      /** The pane's folded sections the owner unfolded: todos, meters. */
      open: Shaped<string[]>
      /** Per preview decision id, the row ids the owner unchecked. */
      unpicked: Shaped<Record<string, string[]>>
    }
  }
}
