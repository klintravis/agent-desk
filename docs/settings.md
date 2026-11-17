[agent-desk](../README.md) / Settings

# Settings

## User settings

Each user can tune model, effort and cache for themselves in `~/.agent-desk/settings.json`, without changing a file the
team shares. The kit reads this file and writes it only through `desk settings set` and `desk settings reset`, and nothing from it reaches a committed file. It is for
choices; the one credential it may hold is `notifyUrl`. `tasks`, `cache`, `leads`, `mergeWip`, `tokenFilter`, `decidePrompt`, `notifyUrl`, `notifyFormat` and `$schema` are the only keys read, and anything else warns by name and is
ignored. A malformed file warns and is ignored. It never breaks a command. The shape is in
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

**Owner ping.** `notifyUrl` is an `http` or `https` URL the watch sends a message to when a new owner decision appears;
`notifyFormat` is `ntfy` (plain text, the default), `slack` or `teams` (JSON `{ "text": ... }`). Both are user-only: a value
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

**Set and reset.** `desk settings set <key> <value> [--team]` checks the value with the rules above and writes it;
`desk settings reset <key> [--team]` removes it (and parents it leaves empty) so the layer below shows through. Keys are
`<task>.model`, `<task>.effort` (for example `lead.model`), `leads`, `mergeWip`, `tokenFilter`, `promptCacheTtl`,
`subagentPromptCacheTtl`, `idleCompaction`, `autoCompactWindow`, `decidePrompt`, `notifyUrl` and `notifyFormat` (these last three without `--team`: they are user-only); any other key is refused with the list. The value is
read as JSON when it parses (`4`, `true`, `150000`), else as a string (`opus`, `5m`). Without `--team` the command
writes your file; with `--team` it writes `desk.config.json`, except a cache key, which goes to the desk's
`.claude/settings.json` (where the desk's cache values live). It exits 1 and changes nothing on a bad value, or on a file that does not
parse. Other keys, key order, indent, line ends, BOM and the final newline are kept; a file with mixed indents is
written with its first indent. A missing file is created. Cache keys and `--team` writes print `run desk sync to apply`.

**Keys for a page.** `desk settings --json` holds `keys`: per settable key except the user-only `notifyUrl` and `notifyFormat`, `value`, `source` (`kit`, `team`,
`personal`, `floor` or `unset`), `allowed` (a list, or `{ min, max }`), the `kit`, `team` and `personal` value, and
`floor` on task keys. A user-only key in `keys` (`decidePrompt`) also has `userOnly: true`, and its `team` is always `null`.
`tasks`, `cache`, `leads` and `mergeWip` keep their fields and their `desk`/`user` source names.

- Run `desk sync` after an edit, and restart open sessions. `desk settings` says when the desk folder has not caught up.
- `promptCacheTtl` and `subagentPromptCacheTtl` take `5m` or `1h` (Claude Code 2.1.242 or later). `1h` is ignored while a
  subscription draws usage credits. `CLAUDE_CODE_PROMPT_CACHE_TTL` and `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL` beat
  these keys, and `desk settings` warns when it sees them.
- `idleCompaction` is a boolean, default true (Claude Code 2.1.290 or later).
- `autoCompactWindow` is the context size, in tokens, at which Claude Code compacts a session on its own: an integer from
  100000 to 1000000. A value outside that range, or not an integer, is ignored with a warning that names the range.
- `modelPricing` is not offered: Claude Code honours it in managed settings only.

## Environment variables

| Variable | Read or set by | Meaning |
|---|---|---|
| `AGENT_DESK_GUARD_GIT_MS` | read by `scripts/merge-guard.mjs` | Milliseconds the merge guard waits for each git call, default 5000; a value that is not a positive whole number keeps the default. Under the plugin the hook is killed at 15 s and the command then passes, so keep it under about 7000. |
| `AGENT_DESK_SETTINGS` | read by `desk` | The user settings file, instead of `~/.agent-desk/settings.json`. Empty means no file and no warning. |
| `AGENT_DESK_CHECK_NAMES` | read by `scripts/release.mjs publish` | The path of the private-names check script. `publish` refuses when it is unset or empty, or when the script finds a name or skips its check. |
| `DESK_HOME` | read by the CLI and the mod; set by the shim, `desk sync` settings and `desk stream` | The desk folder. Without it the CLI walks up from the current folder to `desk.config.json`. |
| `CLAUDE_CODE_SESSION_ID` | read by `desk` (board identity, `desk tokens --session self`) | Session identity: its first 8 characters, else `owner`. Subagents share their parent's. |
| `CLAUDE_PROJECT_DIR` | read by `scripts/subagent-context.mjs` | The root whose settings Claude loaded (else the payload's `cwd`). A hook installed for one checkout answers only when the session is inside it. |
| `CLAUDE_CONFIG_DIR` | read by `scripts/subagent-context.mjs` | Claude's config folder (else `~/.claude`); its `plugins/installed_plugins.json` locates other plugins' agent files for the `desk-read-only` flag (see [the kit](kit.md#read-only-plugin-agents)). |
| `DESK_CHECK_TIMEOUT` | read by `desk check` and `desk wt finish` | Seconds each check step may run before it fails (default 900). `wt finish` limits its repo check and `prePush` the same way, but its default is the desk.config.json `checkTimeout`, else 3600. A step past the limit fails naming the step and this variable. Invalid or non-positive values fall back to the default. |
| `DESK_CHECK_SINCE` | set by `desk wt finish` for its check, read by `scripts/check.mjs --quick` | The sha of the slug's last passed check in its current check cycle (after its newest merge, discard or remove), or, after a clean `wt rebase` of that head with no pass since, the rebased head (see `wt rebase` in [commands](commands.md)). The quick check selects tests from the diff since that commit instead of since the merge-base. It is used only when it is a commit and a strict ancestor of `HEAD` (not `HEAD` itself), else the merge-base applies. `wt finish` sets it, or removes an inherited one, on every run. |
| `DESK_TEST_CONCURRENCY` | set by the owner or a measurement run, read by `scripts/test.mjs` | A whole number from 1 to 64 becomes `--test-concurrency=<n>` on the main `node --test` run (not the flake retries), so that many test files run at once. Anything else, or unset, leaves Node's default. It is never passed on to the tests. |
| `DESK_WHOLE_CHECK` | set by `desk wt finish`, `desk wt rebase`, `desk wt check` and `desk wt whole` | The repo's `wholeCheck` value (`branch` or `batch`), replacing an inherited one. With `batch` the repo's check decides what a branch runs. With `batch`, agent-desk's own check (`scripts/check.mjs --quick`) runs typecheck plus the tests that name the changed paths, even for shared test code or a path no test names; Linux CI and the next `desk wt whole` run everything, and an empty diff still runs everything. |
| `DESK_CHECK_WHOLE` | set by `desk wt check --whole` and `desk wt whole`, read by `scripts/check.mjs --quick` | `1` asks the repo's check for a whole run: agent-desk's quick check then runs every suite whatever the diff and `DESK_WHOLE_CHECK`, and reports `whole`. Both commands also remove `DESK_CHECK_SINCE`. The tip run of `desk wt merge --ready`'s stack sets it too. `desk wt finish`, `desk wt rebase` and every other `desk wt check` remove an inherited one. `scripts/test.mjs` keeps it out of the tests' environment. |
| `DESK_CHECK_SCOPE` | set by `desk wt finish`, `desk wt check` and `desk wt whole` for the check, written by `scripts/check.mjs --quick` and `scripts/test.mjs` | A per-run file under `scratchDir` (`<slug>-<finish|wt-check|whole>-scope-<pid>-<8 random hex>`), deleted first and again once read (an inherited value is replaced). The check writes `whole` when it ran the whole suite, `selected` when it ran only what the diff chose. `wt finish` ends a full run's board line with that word; no report keeps `(full)`. `wt check` reuses only a `passed (whole)` line. The word is the first line; each later `retried: <path>` line (`scripts/test.mjs` appends one per file a passed flake retry ran) becomes a board note `check <sha7> retried: <path>` on a passed check. |
| `DESK_REBASE_PATHS` | set by `desk wt rebase` (and the rebase inside `desk wt finish`) for the repo's `rebaseTest`, read by `scripts/check.mjs --rebase` | The files to test after a rebase by hand or one whose patches changed, one per line, removed again once the step ends. See `repos[].rebaseTest` in [config](config.md). |
| `DESK_LOCK_WAIT_MS` | read by `desk wt rebase`, `desk wt finish` and `desk wt merge --ready`; set to `0` by the tests | Milliseconds between the 3 tries of a rebase whose git lock is held (default 2000). An empty, blank, negative or non-number value falls back to the default. |
| `DESK_PORT` | set by `desk` for every step it runs in a worktree when the repo has `portBase` | The first port of the worktree's block of 10. See `repos[].portBase` in [config](config.md). |
| `DESK_SLUG` | set by `desk wt remove` and `desk wt discard` for the repo's `teardown` | The slug of the worktree going away. |
| `DESK_ALLOW_SUITE` | read by `scripts/test.mjs`, `scripts/check.mjs` and `desk check` | Owner only. Set to `1` to let a whole suite run outside a check slot. Without it, a whole suite runs only inside a check slot (`desk wt check`, `desk wt finish`) or in CI (`CI` or `GITHUB_ACTIONS` set). The suite guard hook denies the ordinary inline forms of setting it (or `CI`, `GITHUB_ACTIONS`) in an agent command; it does not guard against deliberate evasion. |
| `DESK_CHECK_SLOTS_DIR` | read by `desk wt finish`, `scripts/test.mjs`, `scripts/check.mjs` and `desk check`; set by the tests | The folder of the machine-wide check slots (`checkSlots`), instead of `agent-desk-check-slots` under the system temp folder. Only processes that share the folder share the slots. |
| `AGENT_DESK_AGENT` | set by the Claude plugin on the `board stamp` child it runs after a board post; set to `stream` by `desk stream` | The type of the agent that ran `desk board post`. The post itself runs as written: `board post` records the variable as `agent` when the shell has it, and the plugin's stamp line overrides that field for every reader. A command that names it is refused: search for it with the Grep tool, and commit text that holds it with `git commit -F <file>`. |
| `AGENT_DESK_RANK` | set by the Claude plugin on the `board stamp` child only, beside `AGENT_DESK_AGENT` | The model and effort of the posting agent's latest model request (`opus/high`, `sonnet`), empty when the plugin has not seen one. Only `board stamp` reads it, and records it as the stamp's `rank` when it is a known rank; `board post` never does. The verdict floor ranks a stamped verdict by it. A command that names it is refused, as for `AGENT_DESK_AGENT`. |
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
headless stream denies (`dontAsk`), so a stream cannot post.

