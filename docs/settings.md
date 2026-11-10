[agent-desk](../README.md) / Settings

# Settings

## User settings

Each user can tune model, effort and cache for themselves in `~/.agent-desk/settings.json`, without changing a file the
team shares. The kit reads this file and writes it only through `desk settings set` and `desk settings reset`, and nothing from it reaches a committed file. It is for
choices, not secrets: `tasks`, `cache`, `leads`, `mergeWip` and `$schema` are the only keys read, and anything else warns by name and is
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
verdict for the same reason.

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
file. A repo with `merge: "review"` does not count. Run `desk wt merge --ready` to clear the backlog, or pass `--force` to
`wt new`. A bad value warns by key and is ignored. `desk settings` shows it and its source.

**Cache.** Claude Code ranks a desk's committed `.claude/settings.json` above `~/.claude/settings.json`, so a value in your
own Claude settings is shadowed in a desk that sets the key. `desk sync` and `desk wt new` write `cache` into
`.claude/settings.local.json` instead, and only where git confirms that file is ignored; anywhere else they skip it and
warn. Removing a value removes the key at the next full `desk sync`. A key written by `desk wt new` or
`desk sync <checkout>` and removed from your file before any full sync stays in that checkout.

**Set and reset.** `desk settings set <key> <value> [--team]` checks the value with the rules above and writes it;
`desk settings reset <key> [--team]` removes it (and parents it leaves empty) so the layer below shows through. Keys are
`<task>.model`, `<task>.effort` (for example `lead.model`), `leads`, `mergeWip`, `promptCacheTtl`,
`subagentPromptCacheTtl`, `idleCompaction` and `autoCompactWindow`; any other key is refused with the list. The value is
read as JSON when it parses (`4`, `true`, `150000`), else as a string (`opus`, `5m`). Without `--team` the command
writes your file; with `--team` it writes `desk.config.json`, except a cache key, which goes to the desk's
`.claude/settings.json` (where the desk's cache values live). It exits 1 and changes nothing on a bad value, or on a file that does not
parse. Other keys, key order, indent, line ends, BOM and the final newline are kept; a file with mixed indents is
written with its first indent. A missing file is created. Cache keys and `--team` writes print `run desk sync to apply`.

**Keys for a page.** `desk settings --json` holds `keys`: per settable key, `value`, `source` (`kit`, `team`,
`personal`, `floor` or `unset`), `allowed` (a list, or `{ min, max }`), the `kit`, `team` and `personal` value, and
`floor` on task keys. `tasks`, `cache`, `leads` and `mergeWip` keep their fields and their `desk`/`user` source names.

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
| `AGENT_DESK_SETTINGS` | read by `desk` | The user settings file, instead of `~/.agent-desk/settings.json`. Empty means no file and no warning. |
| `DESK_HOME` | read by the CLI and the mod; set by the shim, `desk sync` settings and `desk stream` | The desk folder. Without it the CLI walks up from the current folder to `desk.config.json`. |
| `CLAUDE_CODE_SESSION_ID` | read by `desk` (board identity, `desk tokens --session self`) | Session identity: its first 8 characters, else `owner`. Subagents share their parent's. |
| `CLAUDE_PROJECT_DIR` | read by `scripts/subagent-context.mjs` | The root whose settings Claude loaded (else the payload's `cwd`). A hook installed for one checkout answers only when the session is inside it. |
| `CLAUDE_CONFIG_DIR` | read by `scripts/subagent-context.mjs` | Claude's config folder (else `~/.claude`); its `plugins/installed_plugins.json` locates other plugins' agent files for the `desk-read-only` flag (see [the kit](kit.md#read-only-plugin-agents)). |
| `DESK_CHECK_TIMEOUT` | read by `desk check` and `desk wt finish` | Seconds each check step may run before it fails (default 900). `wt finish` limits its repo check and `prePush` the same way, but its default is the desk.config.json `checkTimeout`, else 3600. A step past the limit fails naming the step and this variable. Invalid or non-positive values fall back to the default. |
| `DESK_CHECK_SLOTS_DIR` | read by `desk wt finish`; set by the tests | The folder of the machine-wide check slots (`checkSlots`), instead of `agent-desk-check-slots` under the system temp folder. Only processes that share the folder share the slots. |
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
  `GH_CONFIG_DIR`, `CLOUD_ML_REGION`, `DESK_HOME`, `DESK_CHECK_TIMEOUT`, `DESK_CHECK_SLOTS_DIR`,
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
`gh auth login` (keyring or hosts file), not one held in `GH_TOKEN`. And the comms server a stream
loads starts without `DESK_TEAM_TOKEN`, so a stream cannot post for the team member.

