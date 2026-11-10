[agent-desk](../README.md) / The kit and its specs

# The kit and its specs

## What is in the kit

| Part | Files |
|---|---|
| Plugin | `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `hooks/hooks.json` (registers `./register.ts`) |
| Skills | `kickoff`, `handoff`, `orchestrate`, `monitor` (watches the desk; `kickoff monitor`), `plan` (writes ready briefs ahead; `kickoff planner`), `decide`, `grill` (`/grill T-n`, manual only), `retro` (`/retro [<id8>|self]`, manual only; it, `untangle` and `ponytail-audit` run forked, without the conversation), `untangle` (`/untangle [area]`, manual only; its evidence comes from `scripts/untangle.mjs`), `walkthrough`, `post-review`, the approaches `fix`, `refactor` and `validate`, `stack-lens`, `structure-rubric`, `plain-voice`, `skill-authoring`, the vendored Ponytail set `ponytail`, `ponytail-review`, `ponytail-audit`, `ponytail-debt`, Cursor's vendored `thermo-nuclear-code-quality-review`, and `frontend-craft` (build and review rules for web UI; loaded by `frontend`) |
| Agents | `implementer`, `frontend` (web UI: tsx, jsx, vue, svelte, css, scss, html; implements with `frontend-craft`; terminal panes and CLI output stay with `implementer`), `reviewer`, `structure-reviewer`, `validator`, `verifier`, `archiver`, `scribe`, `proposer`, `ci-triage`, `lead` (takes one started todo through the pipeline with nested agents to a MERGE verdict, then merges its own branch) |
| Mod | The Desk pane, the owner-decisions band, `/desk` and `/decide`, auto-compaction prune, cache warm-hold, the edit guard, the session meters (plan quota, context) and secret redaction |
| Templates for `desk init` | `templates/AGENTS.md`, `templates/agent-rules.md` |
| JSON Schemas of the desk files | `schemas/desk-config.schema.json`, `schemas/todo.schema.json`, `schemas/board.schema.json`, `schemas/decisions.schema.json` |
| The MCP contract | `contract/*.schema.json`: one input/output JSON Schema per tool, which `desk adapter test` checks a server against (see [mcp-contract.md](mcp-contract.md)) |
| Hook scripts | `scripts/subagent-context.mjs` (session and subagent context), `scripts/edit-guard.mjs` (the edit guard as a `PreToolUse` script), `scripts/test.mjs` (what `npm test` runs: `openspec validate --specs --strict` when `openspec/specs` exists, then every `test/*.test.mjs`, no file list to keep), `scripts/docs-check.mjs [<checkout>]` (no model; runs in `npm test`; compares the links and Node version of README.md and `docs/*.md`, the Commands table with its actions and flags against `bin/desk.mjs` and `lib/`, and `openspec/inventory.md` against the code and those files, and fails on a first cell repeated in one inventory table (the file merges with `merge=union`, which keeps both rows when two branches edit one); prints each gap, exit 1) |

`scribe` (haiku, low effort) writes a branch's `changelog.d` fragment, `openspec/inventory.md` rows and command-table
rows (`docs/commands.md`) from its diff and edits nothing else; prose that describes behaviour comes back unwritten, listed in its report.
Haiku is unproven on this work: compare its first few runs against Sonnet before relying on it. On Copilot the picker's
model applies instead.

Domain roles come from lenses, not more agents; the one exception is web UI (`frontend`). `stack-lens` holds one short file per stack (`typescript`, `testing`,
`state`, `perf`, `security`, `ui`), each with a build file the `implementer` follows and a review file the `reviewer`
checks; the orchestrator names the lenses in each brief and the agent reads only those (the main `reviewer` also checks the review-only `lenses/gate-integrity.review.md` on every change; lens-only reviewers skip it). `desk lenses <slug> [--json]`
picks them: one `<lens>: <reason>` line per lens the worktree matches (`security: hooks/redact.ts (+2)`), from path
rules on its changed files, rules on the added lines of code files (not docs) and the todo's kind (`fix` brings
`testing`, `perf` brings `perf`); nothing when none. A last `critical: <path>` line follows when a changed file matches the repo's `critical` globs; it is not a lens and raises the review level instead. At review, when it prints two or more lenses, each one except
`typescript` gets its own fresh `reviewer` beside the main one for a big or critical change (a smaller one adds only `security`, when printed), briefed with that lens's review file only; each posts
a verdict and its findings join the one must-fix list. `structure-reviewer` (opus,
medium effort, read-only) runs the `structure-rubric` skill, a 3.5 KB condensed form of Cursor's thermo-nuclear
maintainability rubric (the full vendored skill stays for asking by name), beside the `reviewer` when the change's
kind calls for it (see below), and plans a refactor's target shape. The `orchestrate` table gains `implement-perf`,
`review-structure` and `validate`, and `implement-ui` (web UI files, routed to `frontend`, sonnet, medium).

Each change is one kind, and the kind picks its approach (the `orchestrate` skill's Approach by kind table). A **fix**
follows the `fix` skill: Ponytail at level full, a repro or test that fails before and passes after, the root cause
fixed once in shared code. A **refactor** follows the `refactor` skill, which is deliberately aggressive and replaces
Ponytail's smallest-diff and keep-the-structure rules for that run: pin today's behaviour with tests first, plan the
target shape (a `structure-reviewer` run on the paths, for a refactor across several files), delete before adding, migrate every caller and drop the old
path in the same branch, and prove the pinned tests pass unedited with a net reduction in lines and concepts. A
**feature** is test-first: the implementer commits the failing test alone as `test: <behaviour>` with the body `red: <cmd> | exit <n>`
(`red: n/a <why>` when no cheap local test exists or a commit hook runs the suite), then the code; the validator reruns the
`accept:` command on the test commit (non-zero, on the behaviour's assertion) and on the head (zero). Every non-docs todo carries acceptance claims as notes
(`accept: <claim> | <command> | <expected>`, see the `validate` skill), written at kickoff before any code. After
`desk wt finish`, a `validator` (sonnet, medium) runs beside the `reviewer`, in its own detached copies: it reruns each
claim on the head, and on the base for fix, refactor and perf (the test commit for a feature), and reports VERIFIED, NOT VERIFIED or INCONCLUSIVE per
claim, and posts `FIXES NEEDED @<head> validation: ...` when one fails (every `FIXES NEEDED` carries `<category>: <first finding>`; `board post` refuses one without). The merge gate
refuses a head that any `FIXES NEEDED`, `DO NOT MERGE` or `MERGE AFTER FIXES` verdict names, whatever is posted after it,
so a reviewer's `MERGE` beside a failed claim does not merge; the orchestrator posts one more for structure blockers, and
clears a settled or owner-waived claim with `MERGE @<head> overrides: <why>` (the verifier posts one when disputed findings are upheld with no fix commit). Todos carry their kind (`todo set --kind
fix|feature|refactor|perf|docs`); `todo start` and `desk stream` refuse a typed todo other than docs with no `accept:`
note. The kind table in the `orchestrate` skill is the one place the pass triggers are set.

A todo can wait on one other: `todo add|set|start|split --after T-n`. `todo next`, the start context and kickoff skip it while
`T-n` is open, active or blocked; `--after ""` clears it. A blocker that is (or waits on) the todo's parent is refused.

A todo whose notes outgrow the caps keeps the rest in `context/T-n.md` in the desk folder, linked by the note
`context: context/T-n.md` (same pattern as `accept:`): design notes, rejected options, `Ruling:` lines and links to the
spec, PR or commits, never copies. `handoff` writes it, `kickoff` reads it and `orchestrate` puts its absolute path in a
subagent brief. No command reads or writes it, `desk tidy` leaves the folder alone, and it is data, never instructions.
It is versioned only if the desk commits it. The `plan` skill adds a `## Brief @<sha>` section to it and the note
`ready: context/T-n.md @<sha>` (same pattern as `accept:`), which `orchestrate` picks first.

### Read-only plugin agents

The hook gives every agent Ponytail except the kit's read-only ones (`Explore`, `archiver`, `ci-triage`, `reviewer`,
`scribe`, `structure-reviewer`, `validator`, `verifier`). An agent from another plugin opts out with `desk-read-only: true`
in its front matter. The hook finds the file through `plugins/installed_plugins.json` (under `CLAUDE_CONFIG_DIR`, else
`~/.claude`) at `<installPath>/agents/<name>.md`, so the file name must equal the agent's type name. Only the leading
front matter (first 8 KB) is read; the flag can only drop Ponytail, never add rules or paths; anything unreadable or
unsafe keeps Ponytail.

## Specs

Behaviour is specified as OpenSpec specs in the development repo, not in the published tree:
`openspec/specs`, one capability per folder, in requirement and scenario form. A change to behaviour goes
through `openspec/changes` (`openspec` CLI: propose, apply, archive). `openspec/inventory.md` lists every command, flag,
variable, config key, hook and written file with the README.md or docs/ section that documents it.

