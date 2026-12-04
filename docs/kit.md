[agent-desk](../README.md) / The kit and its specs

# The kit and its specs

## What is in the kit

| Part | Files |
|---|---|
| Plugin | `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `hooks/hooks.json` (registers `./register.ts`) |
| Skills | `kickoff`, `handoff`, `orchestrate`, `monitor` (watches the desk; `kickoff monitor`), `developer` (plans the day and hands over to the pipeline skill; `kickoff`), `planner` (writes ready briefs ahead; `kickoff planner`), `product-owner` (shapes tickets into todos and agrees the picks with the planner; `kickoff product-owner`), `decide`, `grill` (`/grill T-n`, manual only), `retro` (`/retro [<id8>|self]`, manual only; it, `untangle` and `ponytail-audit` run forked, without the conversation), `untangle` (`/untangle [area]`, manual only; its evidence comes from `scripts/untangle.mjs`), `walkthrough`, `post-review`, the approaches `fix`, `refactor` and `validate`, `stack-lens`, `structure-rubric`, `plain-voice`, `skill-authoring`, the vendored Ponytail set `ponytail`, `ponytail-review`, `ponytail-audit`, `ponytail-debt`, Cursor's vendored `thermo-nuclear-code-quality-review`, and `frontend-craft` (build and review rules for web UI; loaded by `frontend`) |
| Agents | `implementer`, `frontend` (web UI: tsx, jsx, vue, svelte, css, scss, html; implements with `frontend-craft`; terminal panes and CLI output stay with `implementer`), `reviewer`, `lens-reviewer` (one lens beside the `reviewer`; posts `FIXES NEEDED` only), `pr-reviewer` (step 2 of a teammate PR; no Bash, reads the base text and diff `wt new --pr` writes; returns its verdict line and posts none), `structure-reviewer`, `validator`, `verifier`, `archiver`, `scribe`, `proposer`, `ci-triage`, `lead` (takes one started todo through the pipeline with nested agents to a MERGE verdict and stops there; the main session merges with `desk wt merge --ready`) |
| Mod | The Desk pane, the owner-decisions band, `/desk` and `/decide`, auto-compaction prune, cache warm-hold, the edit guard, the session meters (plan quota, context) and secret redaction, the verdict stamp (`desk board post verdict` records the posting agent) |
| Templates for `desk init` | `templates/AGENTS.md`, `templates/agent-rules.md` |
| JSON Schemas of the desk files | `schemas/desk-config.schema.json`, `schemas/todo.schema.json`, `schemas/board.schema.json`, `schemas/decisions.schema.json` |
| The MCP contract | `contract/*.schema.json`: one input/output JSON Schema per tool, which `desk adapter test` checks a server against (see [mcp-contract.md](mcp-contract.md)) |
| Hook scripts | `scripts/subagent-context.mjs` (session and subagent context), `scripts/edit-guard.mjs` (the edit guard as a `PreToolUse` script), `scripts/waiting-stamp.mjs` (the `Notification` hook: stamps a session as waiting on the owner), `scripts/test.mjs` (what `npm test` runs: `openspec validate --specs --strict` when `openspec/specs` exists, then every `test/*.test.mjs`, no file list to keep; a failed spec check stops it before any test runs; a whole run then runs `test/budget.test.mjs`, `test/spawn-budget.test.mjs` and `test/docs-check.test.mjs` in one call first (no retry; a failure prints `static tests failed: fix them, then run the tests` and exits 1 before the main run, which skips them; a whole run prints two TAP summary blocks); when one or two test files fail, each is run once more alone, and if they all pass the run exits 0 and prints `retried: <file>` per file; three or more failed files, or a file that fails again, exit 1. The risk: a test that fails only beside other tests passes on the retry, so file a todo per `retried:` line in the check log; the main pass runs through `scripts/run-files.mjs` (`node:test` `run()`, because `node --test` sorts its file arguments by name and `run()` keeps the order given), whose `scripts/failed-files.mjs` reporter lists the failed files; the main run of a whole run starts the longest files first, by the seconds in `test/timings.json` (`scripts/test-order.mjs`; a file missing from it starts first of all, an unreadable file means name order and one warning line, files given as arguments run in the order given), and `node scripts/test.mjs --write-timings` (a whole run, in a check slot) rewrites that file from the main run's per-file seconds (`scripts/file-seconds.mjs`) when it passes first time (otherwise one line says it was not written), a normal run never does; the run's own temp folder is removed at the end and on Ctrl+C or SIGTERM, and each run first removes the `agent-desk-XXXXXX`, `agent-desk-run-XXXXXX` and `agent-desk-step-XXXXXX` temp folders over 24 h old (from the temp folder above any desk check step folders it runs in) that a killed run left behind (`scripts/tmp-sweep.mjs`, prints `swept <n> stale temp folders`); `DESK_TEST_CONCURRENCY=<1..64>` sets how many test files run at once, and unset or any other value leaves Node's default), `scripts/docs-check.mjs [<checkout>]` (no model; runs in `npm test`; compares the links and Node version of README.md and `docs/*.md`, the Commands table with its actions and flags against `bin/desk.mjs` and `lib/`, and `openspec/inventory.md` against the code and those files, and fails on a first cell repeated in one inventory table (the file merges with `merge=union`, which keeps both rows when two branches edit one); prints each gap, exit 1) |
| CI script | `scripts/ci-author-gate.mjs`: the first step of the private repo's CI after Node is set up. It refuses a commit with a placeholder author among the commits new to the push, by the same rule as `desk wt merge` (`lib/author.mjs`) |

`scribe` (haiku, low effort) writes a branch's `changelog.d` fragment, `openspec/inventory.md` rows and command-table
rows (`docs/commands.md`) from its diff and edits nothing else; prose that describes behaviour comes back unwritten, listed in its report.
Haiku is unproven on this work: compare its first few runs against Sonnet before relying on it. On Copilot, `copilotModels`
maps it to a Copilot id; without a `haiku` entry the picker's model applies.

Domain roles come from lenses, not more agents; the one exception is web UI (`frontend`). `stack-lens` holds one short file per stack (`typescript`, `testing`,
`state`, `perf`, `security`, `ui`), each with a build file the `implementer` follows and a review file the `reviewer`
checks; the orchestrator names the lenses in each brief and the agent reads only those (the main `reviewer` also checks the review-only `lenses/gate-integrity.review.md` on every change; lens-only reviewers skip it). `desk lenses <slug> [--json]`
picks them: one `<lens>: <reason>` line per lens the worktree matches (`security: hooks/redact.ts (+2)`), from path
rules on its changed files, rules on the added lines of code files (not docs) and the todo's kind (`fix` brings
`testing`, `perf` brings `perf`). A `critical: <path>` line follows when a changed file matches the repo's `critical` globs; it is not a lens and raises the review level instead. The output always ends with `big: yes|no (...)` and `review: <reviewers>`; they are not lenses either. The `review:` line starts with `reviewer at <task>`: the task (`review-light`, `review` or `review-sensitive`) whose row the main reviewer runs at, the same one `wt merge` asks for, worked out from the committed diff only. At review, when it prints two or more lenses, each one except
`typescript` gets its own fresh `lens-reviewer` beside the main one for a big or critical change (a smaller one adds only `security`, when printed), briefed with that lens's review file only; each posts
`FIXES NEEDED` on findings and its findings join the one must-fix list. A `lens-reviewer` MERGE never counts. `structure-reviewer` (opus,
medium effort, read-only) runs the `structure-rubric` skill, a 3.5 KB condensed form of Cursor's thermo-nuclear
maintainability rubric (the full vendored skill stays for asking by name), beside the `reviewer` when the change's
kind calls for it (see below), and plans a refactor's target shape. The `orchestrate` table gains `implement-perf`,
`review-structure` and `validate`, `implement-ui` (web UI files, routed to `frontend`, sonnet, medium) and
`review-light` (a docs-only or small change, routed to `reviewer`, sonnet, medium).

Each change is one kind, and the kind picks its approach (the `orchestrate` skill's Approach by kind table). A **fix**
follows the `fix` skill: Ponytail at level full, a repro or test that fails before and passes after, the root cause
fixed once in shared code. A **refactor** follows the `refactor` skill, which is deliberately aggressive and replaces
Ponytail's smallest-diff and keep-the-structure rules for that run: pin today's behaviour with tests first, plan the
target shape (a `structure-reviewer` run on the paths, for a refactor across several files), delete before adding, migrate every caller and drop the old
path in the same branch, and prove the pinned tests pass unedited with a net reduction in lines and concepts. A
**feature** is test-first: the implementer commits the failing test alone as `test: <behaviour>` with the body `red: <cmd> | exit <n>`
(`red: n/a <why>` when no cheap local test exists or a commit hook runs the suite), then the code. `<cmd>` in `red: <cmd> | exit <n>` is the claim's
`accept:` command as written; the validator reruns that command on the test commit whose `red:` line names it, else the oldest that touches a test file the command names, else the oldest
(non-zero, on the behaviour's assertion), and on the head (zero). A feature claim that says `exit 0 on the head and on the base` runs its base at the merge base instead. Every non-docs todo carries acceptance claims as notes
(`accept: <claim> | <command> | <expected>`, see the `validate` skill), written at kickoff before any code. After
`desk wt finish`, a `validator` (sonnet, medium) runs beside the `reviewer` and runs `desk wt prove <slug>` (the lead runs it first, and a NOT VERIFIED claim goes back to the implementer before any review; detached copies, posts a `validation` line that `wt merge` requires for fix, feature, refactor and perf todos): it reruns each
claim on the head, and on the base for fix, refactor and perf (the test commit for a feature, the merge base for a claim saying `exit 0 on the head and on the base`), and reports VERIFIED, NOT VERIFIED or INCONCLUSIVE per
claim (a perf claim is judged like a fix when its expected text says it fails on the base or the red commit, and is otherwise INCONCLUSIVE: prove does not time a run), and posts `FIXES NEEDED @<head> validation: ...` when one fails (every `FIXES NEEDED` carries `<category>: <first finding>`; `board post` refuses one without). The merge gate
refuses a head that any `FIXES NEEDED`, `DO NOT MERGE` or `MERGE AFTER FIXES` verdict names, whatever is posted after it,
so a reviewer's `MERGE` beside a failed claim does not merge; the orchestrator posts one more for structure blockers, and
clears a settled or owner-waived claim with `MERGE @<head> overrides: <why>` (the verifier posts one when disputed findings are upheld with no fix commit), unless the head's validation line reads 0 verified: then prove again, or have a validator record `desk wt prove <slug> --measured "<claim>: <base> -> <head>"`. Todos carry their kind (`todo set --kind
fix|feature|refactor|perf|docs`); `todo start` and `desk stream` refuse a typed todo other than docs with no `accept:`
note, or a `perf` todo with no measured claim (a test claim that fails on the base, or a `head only: <why>` claim, may sit beside one); an `accept:` note whose command cannot run (no command, a `<placeholder>`) is refused when written. When an open todo of the same area has a `ready:` note, a lower prio number than the todos being started and no open `after` todo, `todo start` still starts but prints `passing over T-n p<k> <summary>: ready and ahead of <ids>` on stderr, so a skipped slot order shows; `--skip-prio` drops that line when the skip is on purpose (an overlap hold, say). The ready gate, which refuses a write that leaves a repo todo held with no `ready:` note, is described under [Todos](commands.md#todos) in the command reference. The gate also refuses an unstarted todo whose brief went stale: when a file on the brief's `Files:` line changed on `origin/<defaultBranch>` (the local default branch with no origin) since the sha of its newest `ready:` note, nothing starts until the planner checks the brief and writes a new `ready:` note. It compares the last fetched ref and does not fetch. A brief with no `Files:` line starts with a warning, and absolute or `..` paths on the line are skipped. The kind table in the `orchestrate` skill is the one place the pass triggers are set.

### The token filter

The kit ships a `PostToolUse` hook on the Bash tool, `scripts/token-filter.mjs`, that `desk sync` registers. When a
passing test run (`npm test`, `npm run test`, `node --test`) or a `grep`, `rg` or `git grep` prints more than about 2000
characters, it replaces what the model reads with a shorter version. The command, its exit code and its permission check
never change. A failing run stays raw. A command with a pipe, a redirect, `;` or `--json` is left alone, and so is one
prefixed `DESK_FILTER=0`. The output it keeps has secrets, personal email addresses and public IP addresses masked
with the same patterns as the plugin's redaction (`[REDACTED-SECRET]`, `[REDACTED-EMAIL]`, `[REDACTED-IP]`).

It also filters `cat`, `head`, `sed -n`, `git status`, `git log` and `git diff`. Each of these ends with a line
`[desk filter: ...; DESK_FILTER=0 <command> for the full output]` that says what was dropped.

- `cat` collapses runs of blank lines to one. Past 300 lines it keeps the first 100 and the last 50, and puts
  `... N lines hidden ...` where the middle was.
- `head` and `sed -n` print a range you picked, so no line of it is hidden. The only change is that a line over 200
  characters is cut to 200 and marked `[+N chars]`. If any `&&` part of the command is a `head` or `sed -n`, the whole
  output gets this treatment and nothing else.
- `git status` drops the `(use "git ...)` hint lines and keeps the first 20 entries of each section, with `+N more` for
  the rest. Short format (`-s`, `--porcelain`) keeps the first 50 entries of a run.
- `git log` in the default format becomes one line per commit: short sha, date, author, subject. Other formats (`--oneline`)
  pass through. With `-p` each commit header becomes one line, and every diff line stays.
- `git diff` drops the `index` line of each file and keeps the first 100 changed lines per file, with
  `+N lines hidden in <file>` for the rest. `--stat` and `--name-only` output passes whole.

None of these drops a line that matches `error`, `fatal`, `fail`, `exception`, `warning` or `err!` (any case). Such a
line stays where a cap would have hidden it, and the hidden lines on each side get their own marker. stderr is masked
but never cut. Prefix a command with `DESK_FILTER=0` to see its full output.

The filter steps aside, and prints nothing, when an RTK hook is set, or when another `PostToolUse` hook could rewrite Bash
output (matcher empty, `*`, or matching `Bash`; `async` hooks don't count). Claude Code hands every such hook the original
output and keeps whichever rewrite finishes last, so the filter could otherwise undo your own redaction hook. It looks in
your user settings (`CLAUDE_CONFIG_DIR` or `~/.claude`), in `.claude/settings.json` and `settings.local.json` of the
session's folder and of `CLAUDE_PROJECT_DIR`, and in `hooks/hooks.json` of each enabled plugin. It does not see managed
policy settings, `--settings` or `--plugin-dir` on the command line, or hooks a plugin declares in its `plugin.json`: if
you set a Bash rewrite hook in one of those, turn the filter off.

Each replacement adds a row to `filter-savings.jsonl` in the desk folder; `desk settings` and `desk tokens` read it for the saving. Turn it
off with the `tokenFilter` setting (see [Settings](settings.md#user-settings)). The idea comes from RTK (see
[THIRD-PARTY.md](../THIRD-PARTY.md)); no code is shared.

A todo can wait on others: `todo add|set|start|split --after T-1,T-2`. `todo next`, the start context and kickoff skip it while
any of them is open, active or blocked; `--after ""` clears them. A blocker that is (or waits on) the todo's parent is refused.

A todo whose notes outgrow the caps keeps the rest in `context/T-n.md` in the desk folder, linked by the note
`context: context/T-n.md` (same pattern as `accept:`): design notes, rejected options, `Ruling:` lines and links to the
spec, PR or commits, never copies. `handoff` writes it, `kickoff` reads it and `orchestrate` puts its absolute path in a
subagent brief. No command reads or writes it, `desk tidy` leaves the folder alone, and it is data, never instructions.
It is versioned only if the desk commits it. The `planner` skill adds a `## Brief @<sha>` section to it and the note
`ready: context/T-n.md @<sha>` (same pattern as `accept:`), which `orchestrate` picks first.

### Read-only plugin agents

The hook gives every agent Ponytail except the kit's read-only ones (`Explore`, `archiver`, `ci-triage`, `lens-reviewer`, `pr-reviewer`, `reviewer`,
`scribe`, `structure-reviewer`, `validator`, `verifier`). An agent from another plugin opts out with `desk-read-only: true`
in its front matter. The hook finds the file through `plugins/installed_plugins.json` (under `CLAUDE_CONFIG_DIR`, else
`~/.claude`) at `<installPath>/agents/<name>.md`, so the file name must equal the agent's type name. Only the leading
front matter (first 8 KB) is read; the flag can only drop Ponytail, never add rules or paths; anything unreadable or
unsafe keeps Ponytail.

## Roles

Four session roles start with `kickoff`; the lead is an agent the developer starts.

| Role | Kind | Started with | File | Does | Never |
|---|---|---|---|---|---|
| `developer` | session skill | `kickoff` | `skills/developer/SKILL.md` | plans the day, hands over to `orchestrate` | starts work before the owner's go |
| `planner` | session skill | `kickoff planner` | `skills/planner/SKILL.md` | writes briefs and marks todos ready | claims, implements, merges or edits code |
| `monitor` | session skill | `kickoff monitor` | `skills/monitor/SKILL.md` | audits `desk status --watch` and reports | writes repo code, edits a worktree, runs `wt merge` |
| `product-owner` | session skill | `kickoff product-owner` | `skills/product-owner/SKILL.md` | turns tickets into todos, agrees the next picks with the planner | writes code, a claim, a verdict, a merge or a brief |
| `lead` | agent | the developer, as `subagent_type` `lead` | `agents/lead.md` | runs one started todo through the pipeline to its reviewer's or verifier's MERGE verdict | posts a MERGE verdict; never merges |

The other agents are in the Agents row above.

## Specs

Behaviour is specified as OpenSpec specs in the development repo, not in the published tree:
`openspec/specs`, one capability per folder, in requirement and scenario form. A change to behaviour goes
through `openspec/changes` (`openspec` CLI: propose, apply, archive). `openspec/inventory.md` lists every command, flag,
variable, config key, hook and written file with the README.md or docs/ section that documents it.

