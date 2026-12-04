[agent-desk](../README.md) / Settings

# Settings

## User settings

Each user can tune model, effort and cache for themselves in `~/.agent-desk/settings.json`, without changing a file the
team shares. The kit reads this file and writes it only through `desk settings set` and `desk settings reset`, and nothing from it reaches a committed file. It is for
choices; the one credential it may hold is `notifyUrl`. `tasks`, `cache`, `leads`, `mergeWip`, `tokenCapDay`, `tokenCapTodo`, `tokenFilter`, `homeIds`, `decidePrompt`, `notifyUrl`, `notifyFormat` and `$schema` are the only keys read, and anything else warns by name and is
ignored. `homeIds` (default `false`) is for a desk that works on another desk's todos: a repo todo then needs its id on its home desk (`desk todo set T-n --home T-n`) before it starts. A malformed file warns and is ignored. It never breaks a command. The shape is in
`schemas/user-settings.schema.json`.

```json
{
  "tasks": { "review": { "model": "sonnet", "effort": "medium" }, "memo": { "model": "fable" } },
  "cache": { "promptCacheTtl": "5m", "subagentPromptCacheTtl": "5m", "idleCompaction": false, "autoCompactWindow": 150000 }
}
```

**Tasks.** The ids are the `Id` column of the table in `skills/orchestrate/SKILL.md`; `desk settings` lists them. Models are `haiku`, `sonnet`, `opus`, `fable` and efforts are `low`, `medium`, `high`, `xhigh`, `max`, each from
lowest to highest; full model ids are rejected. For each value, last wins: the kit table, `tasks` in `desk.config.json`,
your file, then the desk's `floor`, which only raises. `desk settings` shows the result and the source of each value.

The `orchestrate` skill applies resolved values when it spawns an agent, and falls back to its table if `desk settings`
fails. An agent started outside `orchestrate` runs on its frontmatter or its caller's parameters, so none of this
reaches it. `kickoff` and `handoff` write no model or effort into `todo.jsonl` (that file is committed, the user file is
not): a todo carries its kind, and the task id it maps to is resolved at spawn. `desk wt handoff` drops the `by` part of a
verdict for the same reason. The review rows are also the `wt merge` review tier: a cycle needs one verdict at or above
the row of the task that `desk lenses` prints on its `review:` line. `wt merge` works out that task from the committed
diff alone: `review-sensitive` when a file matches a `critical` glob, `review-light` (sonnet, medium) when no security
lens matches and the change is docs-only or at most 60 lines outside tests, and `review` for anything else. To keep
every change at opus/high, as before `review-light` existed, set `floor["review-light"]` to opus/high in
`desk.config.json`; `tasks["review-light"]` does the same, but a user file can lower it. A floor pins one row only:
`floor.review` does not raise `review-light`.

In a desk session with the plugin, the spawn tier guard refuses an `agent-desk:` spawn below the lowest row for its
agent type (the call's model and effort, else the agent file's), so a spawn that names no model cannot fall to the
agent file's default. The plugin reads the rows once, at session start, from `desk home --json`: a changed setting
takes effect at the next session start. A desk that sets `fix-verify` above `desk board floor`'s answer sees verifier
spawns at the floor refused; raise the verifier to the row.

**Floor limits.** A floor holds in the resolver's output and in what the skill passes. It is not a security boundary:

- `CLAUDE_CODE_EFFORT_LEVEL` beats the effort the skill passes, up or down.
- `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1` replaces the model.
- `maxEffortLevel`, org caps and unsupported levels lower effort, and an allowlist can swap a blocked model.
- A user can edit `desk.config.json` or ignore the skill.

`desk settings` and `desk check` warn about the first two when they can see them. A real limit needs managed settings.

**Who sees a cheaper choice.** `desk status` shows your own lowered values and floor raises in one line under the
heading. `reviewer` and `verifier` record the model and effort on their verdict (see [Board](commands.md#board)), which reaches only
people who can read that desk's board.

**Leads.** `leads` is how many `lead` agents the main session runs at once: an integer of at least 1, default 2. Last
wins: the kit, top-level `leads` in `desk.config.json`, then your file. Each lead runs the local check and queues CI on
the one local runner, so raise it only for a machine that keeps up. A value that is not an integer of at least 1 warns
by key and is ignored. `desk settings` shows it and its source; the `orchestrate` skill reads it.

**Merge backlog.** `mergeWip` is how many branches with a `MERGE @` verdict may wait before `desk wt new` refuses to start
more work: an integer of at least 1, default 3. Last wins: the kit, top-level `mergeWip` in `desk.config.json`, then your
file. A repo with `merge: "review"` does not count, nor does a held branch (`desk wt hold`). Run `desk wt merge --ready` to clear the backlog, or pass `--force` to
`wt new`. A bad value warns by key and is ignored. `desk settings` shows it and its source.

**Token caps.** `tokenCapDay` and `tokenCapTodo` cap fresh tokens: input plus cache writes plus output, cache reads left
out. `Tokens today` prints the same sum as `fresh` but refuses nothing. Both are integers of at least 0; 0, the default,
means no cap. Last wins: the kit, the top-level key in `desk.config.json`, then your file. The day is every main
transcript written since local midnight, whole, with its subagents; a todo is every token row of the last 7 days whose
worktree is its slug. At 80% `desk status` warns. At 100% new work is refused: `desk todo start` and `desk stream` exit 1
naming the count, the cap and the key (`--force` does not pass it), and in the Claude plugin a new `agent-desk:lead` spawn
is denied for a capped todo, or any new lead at the day cap. Nested agents and running work are never stopped. The only
override is raising the key. Each `desk status` run (the Desk pane makes one a minute) writes the counts to
`token-caps.json` in the scratch folder, and the plugin reads that file. So the plugin binds a changed cap at the next
status run; with no pane, watch or status run it judges old counts and undercounts, and past midnight or with a bad file
it allows. Two limits: a session running past midnight brings its whole tally into the new day, and a slug reused within
the week inherits the earlier use. A bad value warns by key and is ignored.

**Owner ping.** `notifyUrl` is an `http` or `https` URL the watch sends a message to when a new owner decision appears;
`notifyFormat` is `ntfy` (plain text, the default), `slack` (JSON `{ "text": ... }`) or `teams` (an Adaptive Card message for a Workflows webhook). Both are user-only: a value
in `desk.config.json` is ignored with a warning, and `desk settings set <key> <value> --team` is refused. The URL is a
credential, often with a secret in its path, so `desk settings` prints only `notifyUrl: set` or `unset`, `--json` gives
`"set"` or `null`, and `set` does not echo it. Typing it on the command line leaves it in your shell history; edit the
user file by hand if that matters. `desk settings test notify` sends one test ping and prints the status and host, never the
URL; it exits non-zero when the send fails or no URL is set. A bad value warns by key and is ignored.

**Token filter.** `tokenFilter` is `on` or `off`, default `on`. Last wins: the kit, top-level `tokenFilter` in
`desk.config.json` (team), then your file (personal). `on` lets the hook that `desk sync` registers shrink long output
of passing test runs, searches, file reads and git status, log and diff (see [the kit](kit.md#the-token-filter)). `desk settings` shows one of four states:
`on`, `off (<source>)`, `stepped aside: rtk hook found` when an RTK hook is set, or `stepped aside: other PostToolUse
hook found` when another hook could rewrite Bash output (see [the kit](kit.md#the-token-filter)). When it steps aside,
the kit filter does nothing. The state is worked out for the desk folder; a session in a repo with its own
`.claude/settings.json` hooks can differ. It also shows the tokens saved in the last 7 days. A bad value warns by key and is ignored. To get the full
output of one run, set `DESK_FILTER=0`, in the environment or as a prefix on the command (`DESK_FILTER=0 npm test`).

**Cache.** Claude Code ranks a desk's committed `.claude/settings.json` above `~/.claude/settings.json`, so a value in your
own Claude settings is shadowed in a desk that sets the key. `desk sync` and `desk wt new` write `cache` into
`.claude/settings.local.json` instead, and only where git confirms that file is ignored; anywhere else they skip it and
warn. Removing a value removes the key at the next full `desk sync`. A key written by `desk wt new` or
`desk sync <checkout>` and removed from your file before any full sync stays in that checkout.

**Set and reset.** `desk settings set <key> <value> [--team]` (or `desk settings set notifyUrl -`, which reads the URL from stdin as one trimmed line; `-` on any other key is a usage error) checks the value with the rules above and writes it;
`desk settings reset <key> [--team]` removes it (and parents it leaves empty) so the layer below shows through;
`desk settings reset <task id> [--team]` (for example `reset lead`) removes both the task's model and its effort in one write. Keys are
`<task>.model`, `<task>.effort` (for example `lead.model`), `leads`, `mergeWip`, `tokenCapDay`, `tokenCapTodo`, `tokenFilter`, `promptCacheTtl`,
`subagentPromptCacheTtl`, `idleCompaction`, `autoCompactWindow`, `homeIds`, `checkTimeout`, `checkSlots`, `outputStyle` (these three only with `--team`), `decidePrompt`, `notifyUrl` and `notifyFormat` (these last three without `--team`: they are user-only); any other key is refused with the list. The value is
read as JSON when it parses (`4`, `true`, `150000`), else as a string (`opus`, `5m`). Without `--team` the command
writes your file; with `--team` it writes `desk.config.json`, except a cache key, which goes to the desk's
`.claude/settings.json` (where the desk's cache values live). It exits 1 and changes nothing on a bad value, or on a file that does not
parse. Other keys, key order, indent, line ends, BOM and the final newline are kept; a file with mixed indents is
written with its first indent. A missing file is created. Cache keys and `--team` writes print `run desk sync to apply`.

**The desk's own keys.** The Desk section holds three keys that live only in `desk.config.json`: `checkTimeout` (whole seconds, at least 1,
default 3600), `checkSlots` (an integer of at least 1, default 2) and `outputStyle` (text of at most 40 characters with no control
characters, default `Concise`; the empty string is allowed and leaves the output style alone). They have no user layer: a user file that
names one is warned as an unknown key. `desk settings set checkSlots 3` is refused with `checkSlots is a desk setting: add --team`, and so is
`reset`; `desk settings set checkSlots 3 --team` writes the file, and `desk settings reset checkSlots --team` removes the key so the default
shows again. An `outputStyle` argument is taken as the text it is, not as JSON, so `123` is written as the string `"123"`.
A refusal names the key and the rule, never the value. Five more rows are shown and never changed: `harnesses`, `worktreesDir`, `scratchDir`,
`profile` and `kitVersion`. `set` and `reset` of one is refused with `<key> is read-only here`. The two folders are read-only because
moving one strands the worktrees or files already in it; `kitVersion` is written by `desk sync`.

**The Advanced section.** One read-only row for each environment variable of [the table below](#environment-variables) that is not
`internal`, named like the variable, with `section` `advanced` (the last of `sections`). Its `value` is `set` with source `env` when
the variable exists in the process that ran `desk settings` (an empty value counts), else `null` with source `unset`. Never the
variable's content. `set` and `reset` of one is refused with `<key> is read-only here`, and plain `desk settings` prints none of them.

**Keys for a page.** `desk settings --json` holds `keys`: per settable key except the user-only `notifyUrl`, `value`, `source` (`kit`, `team`,
`personal`, `floor` or `unset`), `allowed` (a list, `{ min, max }` or `{ text }`, the longest length), the `kit`, `team` and `personal` value, and
`floor` on task keys. A user-only key in `keys` (`decidePrompt`, `notifyFormat`) also has `userOnly: true`, and its `team` is always `null`.
A desk key (`checkTimeout`, `checkSlots`, `outputStyle`) has `teamOnly: true` and `personal: null`; a read-only row has `readOnly: true` and `null` for `allowed`, `kit`, `team`, `personal` and `file`.
Each entry also has `section` (the id of the page section it sits in) and `file` (the committed file a team write goes to, `null` for a user-only key); the top-level `sections` lists `[id, title]` pairs in page order, and a key whose `section` is not listed goes under Other.
`tasks`, `cache`, `leads` and `mergeWip` keep their fields and their `desk`/`user` source names.

- Run `desk sync` after an edit, and restart open sessions. `desk settings` says when the desk folder has not caught up.
- `promptCacheTtl` and `subagentPromptCacheTtl` take `5m` or `1h` (Claude Code 2.1.242 or later). `1h` is ignored while a
  subscription draws usage credits. `CLAUDE_CODE_PROMPT_CACHE_TTL` and `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL` beat
  these keys, and `desk settings` warns when it sees them.
- `idleCompaction` is a boolean, default true (Claude Code 2.1.290 or later).
- `autoCompactWindow` is the context size, in tokens, at which Claude Code compacts a session on its own: an integer from
  100000 to 1000000. A value outside that range, or not an integer, is ignored with a warning that names the range.
- `modelPricing` is not offered: Claude Code honours it in managed settings only.

### Setup check

`desk settings --json` ends with `health`: rows `{ id, state, text, fix }`, the shape `desk comms doctor --json` prints.
`state` is `ok`, `warn`, `fail` or `skipped`; `fix` is one line on a `warn` or `fail` row and `''` otherwise.

| Row id | When | Says |
| --- | --- | --- |
| `kit-version` | always | `warn` when the major of the `kitVersion` in `desk.config.json` differs from the installed kit's (a merge moves only the minor); fix `./desk sync` |
| `agent-files` | `copilot` in `harnesses` | each file in `.github/agent-desk-manifest.json` exists and still has its recorded hash (line endings do not count): `fail` for a missing file, a missing manifest or a path `desk sync` does not manage, `warn` for an edited file; fix `./desk sync` |
| `agent-models` | `copilot` in `harnesses` | `warn` when a listed `.github/agents/*.agent.md` has no `model:`; fix names `copilotModels` |
| `config`, `server-entry`, `addon`, `signed-in`, `health`, `metadata`, `signin-prompt` | `services.comms` is set | the rows of `desk comms doctor`, same ids and words |

Without `--online` the command reads files only: the comms rows `health`, `metadata` and `signin-prompt` are `skipped`
with the text `run the check`. `desk settings --online` runs them, up to three requests to `services.comms.url`.

The text output ends with a `Setup` section: a count line such as `Setup: 5 ok, 1 warn, 1 skipped (desk settings --online
runs the skipped checks)` (the hint appears only when a row is skipped), then one line per `warn` and `fail` row in the
format of `desk comms doctor`. The rows never change the exit code.

The VS Code extension's Settings page draws the rows as a Setup group above the sections, one line each: the state as a
word (`ok`, `warn`, `fail`, `skipped`), the text and the fix. The group ignores Changed only and the Team scope. Run check
reads again with `--online` (the page's other reads stay offline) and is disabled until that answer arrives. Changing either of the two editor settings below re-reads the page (offline), so a fixed row clears without Run check. A fix that is
exactly one `./desk` command, such as `./desk sync`, gets a Copy button; it copies the fix of that row and runs nothing.

With the `copilot` harness the extension adds two rows the CLI cannot read, from the editor's own settings. The text names
the layer that holds the value (workspace folder, workspace, user, default; the first one set wins).

| Row id | When | Says |
| --- | --- | --- |
| `chat.useAgentsMdFile` | an `agent-files` row | `fail` when it is `false`: Copilot does not read AGENTS.md; fix: set it to `true` in that layer, or in the user settings when only the default sets it |
| `chat.mcp.autostart` | a `server-entry` row | `warn` when it is `never`: the comms server does not start with the chat; fix: set it to `newAndOutdated` in that layer, or in the user settings when only the default sets it |

## Environment variables

The Advanced section of the Settings page (and the `advanced` keys of `desk settings --json`) lists every variable here
that is not marked `internal`, read-only, as `set` or `not set`; never its value. It shows the environment of the
process that ran `desk settings`: for the VS Code extension that is its extension host, not the terminal your Claude
session started in. A variable set to an empty string counts as set. `lib/envkeys.mjs` holds the names, and
`test/envkeys.test.mjs` fails when this table, that file and the code disagree.

| Variable | Read or set by | Meaning |
|---|---|---|
| `DESK_LENIENT` | set by the hooks that read a desk of another kit version; read by every config load | Any non-empty value, `0` included, makes the config load ignore unknown keys instead of refusing them. |
| `DESK_COMMS_BACKEND` | read by the comms stdio server (add-on) | `folder` (the default) or `http`; the stdio server reads only a folder channel and refuses `http`, pointing at the remote `/mcp` server. |
| `DESK_COMMS_ROOT` | read by the comms stdio server (add-on) | The absolute folder that holds the comms channel; the server refuses to start without it. |
| `DESK_COMMS_CHANNEL` | read by the comms stdio server (add-on) | The channel name: letters, digits, dots, dashes and underscores, up to 64. Unset, the desk folder's name. |
| `DESK_COMMS_SOURCE` | read by the comms stdio server (add-on) | An optional label stored as the session of each post. |
| `DESK_COMMS_URL` | read by the comms stdio server (add-on) | The address of an http channel. The stdio server refuses it. The settings page never shows it. |
| `DESK_TEAM_TOKEN` | read by the comms smoke check (add-on) | The automation token the smoke check sends. A credential: the page says only whether it is set, and `desk stream` never passes it on. |
| `CLAUDE_CODE_EFFORT_LEVEL` | read by Claude Code; warned about by `desk settings` | Claude Code's own effort level. It overrides the resolved effort of every task, floor included. |
| `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` | read by Claude Code; warned about by `desk settings` | Forces the model of every subagent. It overrides the resolved model, floor included. |
| `CLAUDE_CODE_PROMPT_CACHE_TTL` | read by Claude Code; warned about by `desk settings` | Claude Code's own cache lifetime. It takes precedence over `promptCacheTtl`. |
| `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL` | read by Claude Code; warned about by `desk settings` | Claude Code's own subagent cache lifetime. It takes precedence over `subagentPromptCacheTtl`. |
| `AGENT_DESK_GUARD_GIT_MS` | read by `scripts/merge-guard.mjs` | Milliseconds the merge guard waits for each git call, default 5000; a value that is not a positive whole number keeps the default. Under the plugin the hook is killed at 15 s and the command then passes, so keep it under about 7000. |
| `AGENT_DESK_SETTINGS` | read by `desk` | The user settings file, instead of `~/.agent-desk/settings.json`. Empty means no file and no warning. |
| `AGENT_DESK_CHECK_NAMES` | read by `scripts/release.mjs publish` | The path of another private-names check script. Unset or empty, `publish` runs the kit's own `scripts/check-names.mjs`, which reads `~/.agent-desk/private-names.txt`. `publish` refuses when the script finds a name or skips its check. |
| `DESK_COMMS_BUDGET_MS` | read by every `board post` and the `desk status --watch` heartbeat; set by the tests | Milliseconds a comms event may take to send, default 2000. Only a positive whole number counts; anything else keeps the default. For tests only. |
| `DESK_REVIEW_GUARD_GIT_MS` | read by `scripts/review-guard.mjs`; set by the tests | Milliseconds the review guard waits for its git read, default 3000. Only a positive whole number counts; anything else keeps the default. A timed-out read still allows the call. For tests only. |
| `DESK_HOME` | read by the CLI and the mod; set by the shim, `desk sync` settings and `desk stream` | The desk folder. Without it the CLI walks up from the current folder to `desk.config.json`. |
| `DESK_SHELL_PID` | internal; set by the `desk` shim; read and removed from the environment by `bin/desk.mjs` | The pid of the shell that ran the shim (its Windows pid under Git Bash). A check that waits for a slot leaves the queue once that process is gone (else once its parent process is gone). It is removed before the command runs anything, so no child sees it. Run `desk sync` to get a shim that sets it. |
| `CLAUDE_CODE_SESSION_ID` | read by `desk` (board identity, `desk tokens --session self`) | Session identity: its first 8 characters, else `owner`. Subagents share their parent's. |
| `CLAUDE_PROJECT_DIR` | read by `scripts/subagent-context.mjs` | The root whose settings Claude loaded (else the payload's `cwd`). A hook installed for one checkout answers only when the session is inside it. |
| `CLAUDE_CONFIG_DIR` | read by `scripts/subagent-context.mjs` | Claude's config folder (else `~/.claude`); its `plugins/installed_plugins.json` locates other plugins' agent files for the `desk-read-only` flag (see [the kit](kit.md#read-only-plugin-agents)). |
| `DESK_MIN_FREE_MB` | set by the owner or a test, read by every test run the desk starts (`wt check`, `wt finish`, `wt rebase`, `wt prove`, `wt whole`) and by `desk status` | The free space, in MB (2^20 bytes), a check needs on the worktree's drive and on the temp folder's drive (default 2048, 2 GB). Below it the run exits 1 (a `wt prove` 3) with `disk: <n> MB free on <path>, a check needs <floor> MB: free space, then run this again` before it queues for a check slot, and asks again when a waiting run takes the slot. Nothing runs and no `failed` line is posted; `wt finish`, `wt rebase` and `wt whole` post `check <sha7> stopped: disk full` in place of a result. A drive whose free space cannot be read never refuses. Only digits count; anything else keeps the default. `desk status` shows the free space of the worktrees drive in its Checks section. |
| `DESK_CHECK_TIMEOUT` | read by `desk check` and `desk wt finish` | Seconds each check step may run before it fails (default 900 for `desk check`; `wt finish` uses `checkTimeout`). `wt finish` limits its repo check and `prePush` the same way, but its default is the desk.config.json `checkTimeout`, else 3600. A step past the limit fails naming the step and this variable. If a process the step started still holds the step's output 5 s after the kill, the step fails anyway, and its output names the step's pid. Invalid or non-positive values fall back to the default. Each step runs with its own `agent-desk-step-XXXXXX` folder as `TMP`, `TEMP` and `TMPDIR`. The desk deletes it when the step ends, a killed step included. A folder that cannot be deleted is left for the 24 h sweep of `scripts/test.mjs`. |
| `DESK_CHECK_SINCE` | set by `desk wt finish` for its check, read by `scripts/check.mjs --quick` | The sha of the slug's last passed check in its current check cycle (after its newest merge, discard or remove), or, after a clean `wt rebase` of that head with no pass since, the rebased head (see `wt rebase` in [commands](commands.md)). The quick check selects tests from the diff since that commit instead of since the merge-base. It is used only when it is a commit and a strict ancestor of `HEAD` (not `HEAD` itself), else the merge-base applies. `wt finish` sets it, or removes an inherited one, on every run. |
| `DESK_TEST_CONCURRENCY` | set by the owner or a measurement run, read by `scripts/test.mjs` | A whole number from 1 to 64 sets how many test files the main pass runs at once (the concurrency of `node:test` `run()`; the flake retries run one file alone). Anything else, or unset, leaves Node's default (the CPU count minus 1). It is never passed on to the tests. |
| `DESK_WHOLE_CHECK` | set by `desk wt finish`, `desk wt rebase`, `desk wt check` and `desk wt whole` | The repo's `wholeCheck` value (`branch` or `batch`), replacing an inherited one. With `batch` the repo's check decides what a branch runs. With `batch`, agent-desk's own check (`scripts/check.mjs --quick`) runs typecheck plus the tests that name the changed paths, even for shared test code or a path no test names; Linux CI and the next `desk wt whole` run everything, and an empty diff still runs everything. |
| `DESK_CHECK_WHOLE` | set by `desk wt check --whole` and `desk wt whole`, read by `scripts/check.mjs --quick` | `1` asks the repo's check for a whole run: agent-desk's quick check then runs every suite whatever the diff and `DESK_WHOLE_CHECK`, and reports `whole`. Both commands also remove `DESK_CHECK_SINCE`. The tip run of `desk wt merge --ready`'s stack sets it too. `desk wt finish`, `desk wt rebase` and every other `desk wt check` remove an inherited one. `scripts/test.mjs` keeps it out of the tests' environment. |
| `DESK_CHECK_SCOPE` | set by `desk wt finish`, `desk wt check` and `desk wt whole` for the check, written by `scripts/check.mjs --quick` and `scripts/test.mjs` | A per-run file under `scratchDir` (`<slug>-<finish|wt-check|whole>-scope-<pid>-<8 random hex>`), deleted first and again once read (an inherited value is replaced). The check writes `whole` when it ran the whole suite, `selected` when it ran only what the diff chose. `wt finish` ends a full run's board line with that word; no report keeps `(full)`. `wt check` reuses only a `passed (whole)` line. The word is the first line; each later `retried: <path>` line (`scripts/test.mjs` appends one per file a passed flake retry ran) becomes a board note `check <sha7> retried: <path>` on a passed check. |
| `DESK_REBASE_PATHS` | set by `desk wt rebase` (and the rebase inside `desk wt finish`) for the repo's `rebaseTest`, read by `scripts/check.mjs --rebase` | The files to test after a rebase by hand or one whose patches changed, one per line, removed again once the step ends. See `repos[].rebaseTest` in [config](config.md). |
| `DESK_LOCK_WAIT_MS` | read by `desk wt rebase`, `desk wt finish` and `desk wt merge --ready`; set to `0` by the tests | Milliseconds between the 3 tries of a rebase, or of the stack's landing step, whose git lock is held (default 2000). An empty, blank, negative or non-number value falls back to the default. |
| `DESK_PORT` | internal; set by `desk` for every step it runs in a worktree when the repo has `portBase` | The first port of the worktree's block of 10. See `repos[].portBase` in [config](config.md). |
| `DESK_SLUG` | internal; set by `desk wt remove` and `desk wt discard` for the repo's `teardown` | The slug of the worktree going away. |
| `DESK_MERGED` | internal; set by `desk wt merge` for the repo's `afterMerge` | The slugs the call merged, separated by spaces. |
| `DESK_BASE` | internal; set by `desk wt merge` for the repo's `afterMerge` | The main checkout's head before the call moved it. |
| `DESK_HEAD` | internal; set by `desk wt merge` for the repo's `afterMerge` | The sha that landed on the default branch. |
| `DESK_ALLOW_SUITE` | read by `scripts/test.mjs`, `scripts/check.mjs` and `desk check` | Owner only. Set to `1` to let a whole suite run outside a check slot. Without it, a whole suite runs only inside a check slot (`desk wt check`, `desk wt finish`) or in CI (`CI` or `GITHUB_ACTIONS` set). The suite guard hook denies the ordinary inline forms of setting it (or `CI`, `GITHUB_ACTIONS`) in an agent command; it does not guard against deliberate evasion. |
| `DESK_CHECK_SLOTS_DIR` | read by `desk wt finish`, `scripts/test.mjs`, `scripts/check.mjs` and `desk check`; set by the tests, and by the desk for each check step it runs | The folder of the machine-wide check slots (`checkSlots`), instead of `agent-desk-check-slots` under the system temp folder. Only processes that share the folder share the slots. A check step's temp folder is its own, so the desk passes the step its slots folder here, unless the step's env already sets one. |
| `AGENT_DESK_AGENT` | internal; set by the Claude plugin on the `board stamp` child it runs after a board post; set to `stream` by `desk stream` | The type of the agent that ran `desk board post`. The post itself runs as written: `board post` records the variable as `agent` when the shell has it, and the plugin's stamp line overrides that field for every reader. A command that names it is refused: search for it with the Grep tool, and commit text that holds it with `git commit -F <file>`. |
| `AGENT_DESK_RANK` | internal; set by the Claude plugin on the `board stamp` child only, beside `AGENT_DESK_AGENT` | The model and effort of the posting agent's latest model request (`opus/high`, `sonnet`), empty when the plugin has not seen one. Only `board stamp` reads it, and records it as the stamp's `rank` when it is a known rank; `board post` never does. The verdict floor ranks a stamped verdict by it. A command that names it is refused, as for `AGENT_DESK_AGENT`. |
| `DESK_FILTER` | read by `scripts/token-filter.mjs` | `0` turns the token filter off for the session, or for one command when written before it. |
| `AGENT_DESK_COLD_GUARD` | read by the mod | `refuse` drops the first send to a cold cache; anything else only warns. |
| `CLAUDE_CODE_ENABLE_FUNCTION_HOOKS` | read by Claude Code | `1` turns on the mod's function hooks. |
| `CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_CODE_SSE_PORT`, `CLAUDE_CODE_MESSAGING_SOCKET`, `CLAUDE_CODE_MESSAGING_TOKEN`, `CLAUDE_PID`, `CLAUDE_CODE_SESSION_ATTENDED`, `CLAUDE_CODE_CHILD_SESSION` | removed by `desk stream` | Stripped from the stream child's environment, with `CLAUDE_CODE_SESSION_ID`. |
| `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN`, `GITHUB_ENTERPRISE_TOKEN`, `DESK_TEAM_TOKEN` | removed by `desk stream` | Never reach the stream child, even when `streamEnv` lists them. |

### The stream child's environment

`desk stream` passes the child only the variables on an allowlist; everything else stays behind. Names
are compared without case (`Path` passes as `PATH`, `gh_token` is dropped like `GH_TOKEN`).
`desk stream --dry-run` prints the names that would pass on its `env:` line, never a value.

- Names: `PATH`, `PATHEXT`, `HOME`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `TEMP`, `TMP`, `TMPDIR`,
  `SYSTEMROOT`, `SYSTEMDRIVE`, `WINDIR`, `COMSPEC`, `PROGRAMFILES`, `PROGRAMFILES(X86)`, `PROGRAMW6432`,
  `COMMONPROGRAMFILES`, `COMMONPROGRAMFILES(X86)`, `COMMONPROGRAMW6432`, `PROGRAMDATA`, `ALLUSERSPROFILE`,
  `HOMEDRIVE`, `HOMEPATH`, `USERNAME`, `USERDOMAIN`, `COMPUTERNAME`, `OS`, `PROCESSOR_ARCHITECTURE`,
  `NUMBER_OF_PROCESSORS`, `USER`, `LOGNAME`, `SHELL`, `TZ`, `LANG`, `TERM`, `HTTP_PROXY`, `HTTPS_PROXY`,
  `NO_PROXY`, `ALL_PROXY`, `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `SSL_CERT_DIR`, `SSH_AUTH_SOCK`,
  `GH_CONFIG_DIR`, `CLOUD_ML_REGION`, `DESK_HOME`, `DESK_FILTER`, `DESK_CHECK_TIMEOUT`, `DESK_CHECK_SLOTS_DIR`,
  `AGENT_DESK_SETTINGS` and `AGENT_DESK_COLD_GUARD`.
- Prefixes: `LC_`, `XDG_`, `CLAUDE_`, `ANTHROPIC_`, `VERTEX_REGION_` (the model's own credentials and
  provider setup live there). `AWS_` passes only when the caller has `CLAUDE_CODE_USE_BEDROCK` set, and
  `GOOGLE_` only when it has `CLAUDE_CODE_USE_VERTEX` set.
- The desk's `streamEnv` names (see [the config](config.md)).
- Never: `CLAUDECODE`, `CLAUDE_CODE_SESSION_ID`, `CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_CODE_SSE_PORT`,
  `CLAUDE_CODE_MESSAGING_SOCKET`, `CLAUDE_CODE_MESSAGING_TOKEN`, `CLAUDE_PID`,
  `CLAUDE_CODE_SESSION_ATTENDED`, `CLAUDE_CODE_CHILD_SESSION`, `NODE_OPTIONS`, `GH_TOKEN`,
  `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN`, `GITHUB_ENTERPRISE_TOKEN` and `DESK_TEAM_TOKEN`, whatever
  matched. `DESK_HOME` is then set to the desk folder.

Two consequences. `gh` in a stream (PR create, the CI wait) works only with a login stored by
`gh auth login` (keyring or hosts file), not one held in `GH_TOKEN`. And a stream never gets
`DESK_TEAM_TOKEN`. The folder comms server does not read it. The http one is a remote OAuth `/mcp`
entry that uses Claude Code's stored login, with `comms_post` in `permissions.ask`, which a
headless stream denies (`dontAsk`), so a stream cannot post. With `"writes": "allow"` on
`services.comms` the stream still gets `comms_post` in `--disallowedTools`.

