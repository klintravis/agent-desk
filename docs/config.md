[agent-desk](../README.md) / Config

# Config

## Config reference (`desk.config.json`)

Paths are relative to the desk folder. Any key not listed here, apart from `$schema`, is refused by the CLI (the merge guard and subagent context hooks ignore it), as is a `tasks` entry that is not an object or has a key besides `model` and `effort`; the message names the key.

```json
{
  "kitVersion": "0.2.0",
  "worktreesDir": "../worktrees",
  "scratchDir": "scratch",
  "harnesses": ["claude", "copilot"],
  "outputStyle": "Concise",
  "permissions": { "allow": [], "deny": [], "ask": [], "additionalDirectories": [] },
  "repos": [
    { "id": "app", "kind": "git", "path": "../app", "gh": "you/app", "defaultBranch": "main",
      "branchPrefix": "agent/", "worktreePrefix": "app-", "install": "npm ci", "build": "npm run build", "check": "npm test", "prePush": "", "quickCheck": "", "fastLane": "", "bookkeepingCheck": "", "rebaseTest": "", "wholeCheck": "branch", "wholeAfter": 5, "waveWait": 15, "critical": ["db/**"], "carryPaths": [], "workflow": { "check": "npm run spec:check" } },
    { "id": "tools", "path": "../tools" },
    { "id": "notes", "kind": "folder", "path": "../notes" }
  ]
}
```

| Field | Default | Meaning |
|---|---|---|
| `kitVersion` | written by `init` and `desk sync` | The installed kit version the desk files were last written with. `desk check` warns when it differs from the kit in `node_modules`. |
| `worktreesDir` | `../worktrees` | Where worktrees live. One worktree is `<worktreePrefix><slug>`. |
| `scratchDir` | `scratch` | Stream prompts and logs, and the status caches (`status-gh.json`, `status-version.json`, and `tokens-cache.json`, the per-transcript token tally; deleting it only costs one re-read). |
| `harnesses` | `["claude"]` (`init` writes both) | Which harness files `desk sync` writes: a non-empty array of `claude` and `copilot`; anything else is refused. |
| `copilotModels` | none | Maps a kit model alias (`haiku`, `sonnet`, `opus`, `fable`) to the Copilot model id `desk sync` writes as `model` in `.github/agents/*.agent.md`: a string, or an ordered array of strings that Copilot tries in turn. A string is the portable form, since github.com takes a string only. An alias with no entry gets no `model`, so the picker's model applies, and sync warns once with the aliases the map lacks. Read the ids from VS Code's completion on `model:` in a `.github/agents/*.agent.md` file. Example: `{ "sonnet": "x-medium", "opus": ["x-large", "x-medium"] }`. An unknown alias, an empty string or an empty array is refused. |
| `outputStyle` | `"Concise"` | Claude output style. `desk sync` writes it as `outputStyle` into every `settings.local.json` it writes, so main sessions use it (a `desk stream` run reads no settings file and runs without it), and subagents (which ignore output styles) get a one-line "reply concisely" rule when it is `Concise`. `""` writes nothing and removes an `outputStyle` an earlier sync wrote (one you set yourself stays). Must be a string. |
| `checkTimeout` | `3600` | Seconds `desk wt finish` lets the repo `check` and `prePush` run before it kills them and their process tree. A number of at least 1; `DESK_CHECK_TIMEOUT` wins when set. `desk check` keeps its own 900 s per step. |
| `checkSlots` | `2` | How many repo checks `desk wt finish` runs at once on this machine (`desk wt check` and the agents' full-suite runs take slots too), counted across every desk. A further check waits for a free slot and prints `waiting for a check slot (held by <slug>, <n> min)` about once a minute (full checks go first, see [wt finish](commands.md)); the wait does not count toward `checkTimeout`. A slot whose process died is freed. An integer of at least 1. The slots are files in `agent-desk-check-slots` under the system temp folder, or in `DESK_CHECK_SLOTS_DIR` when set. A waiting check leaves a `wait-<pid>` file there until it takes a slot or exits. One more file, `slot-fast`, is the reserved slot for a small quick check (`repos[].fastLane`). |
| `streamTools` | absent (kit default) | The permission rules a `desk stream` run may use, passed as `--allowedTools`; `--tools` gets each rule's tool name once (the part before `(`, `mcp__` names left out). The kit default is `Read`, `Grep`, `Glob`, `Edit`, `Write`, `Agent`, `Skill`, `TodoWrite`, `Bash(git *)`, `Bash(npm *)` and `Bash(node *)`. A list replaces that default, so name every rule a stream needs (`Bash(gh *)`, `Bash(openspec *)`, ...). `Bash(./desk *)` and `Bash(<desk folder>/desk *)` are always added; a board post runs as written under them. `[]` loads, but `desk stream` then refuses. An array of non-empty strings. A stream reads no settings file, so these rules are its whole allow list: an `allow` rule in the desk's or the user's Claude settings no longer adds to it. A desk with no `streamTools` therefore has no bare `Bash`, `PowerShell` or web tools in a stream; list them here if its streams need them. A rule here does not lift a `permissions.deny` or `permissions.ask` rule or a role's write tool: a stream gets all of those as denies. The quoted `"<desk folder>/desk" ...` call needs no entry: the `Bash(<desk folder>/desk *)` rule covers it. A rule starting with `mcp__` loads the MCP servers in `<desk folder>/.mcp.json`, which must exist. See [Streams](commands.md#streams). |
| `streamEnv` | absent | Variable names added to the `desk stream` child's env allowlist (`JAVA_HOME`, `GOPATH`, ...), compared without case. `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN`, `GITHUB_ENTERPRISE_TOKEN` and `DESK_TEAM_TOKEN` never pass, even when listed. An array of non-empty strings. See [Environment variables](settings.md#environment-variables). |
| `profile` | absent | `developer` or `research`: which plugin set the desk uses. Absent stays absent; any other value is refused, also by hooks. A `desk stream` run loads only the agent-desk plugin, not the profile's. |
| `addons` | absent | Unique add-ons to turn on; only `comms` exists. Anything else, or a repeat, is refused. |
| `roles` | absent | MCP servers per role, keys `tracker`, `wiki`, `comms` only. `tracker` and `wiki`: `{ "command": "node", "args": [...], "env": { "NAME": "value" } }` (`command` required, env values strings). `comms`: `{ "backend": "folder", "root": "../comms" }` or `{ "backend": "http", "url": "https://...", "channel": "team" }` (`roles.comms.channel` is required with http; the old `board` key is refused by name; the `url` must be `https:`, or `http:` only on `127.0.0.1`, `localhost` or `[::1]`, with no user, password, query or fragment, since the server receives your sign-in token; `url` is the comms service's base URL, whose `/health` answers `{"ok":true}`, and the identity provider's issuer goes in the service's `COMMS_ISSUERS`, never in the desk (Authentik, `.well-known`, `/authorize` and `/token` URLs are refused; Keycloak and Entra issuers are not recognised); optional `roles.comms.clientId`, default `agent-desk`, and `roles.comms.callbackPort` 1024-65535, default `8765`, which must match the redirect URI registered at the identity provider; `desk sync` writes the remote `/mcp?channel=<channel>` server with an `oauth` block and no token); `channel` is optional with folder, and `clientId` and `callbackPort` are refused there; needs `"comms"` in `addons`, and `root` resolves against the desk folder. With a folder comms server, `desk sync` runs `npm ci --omit=dev` once in the kit's `addons/comms` when its dependencies are missing, and only warns when npm fails. No literal secret in any value: use a `"${VAR}"` reference (a value that matches the secret patterns is refused, naming the role only). With `roles` set, `permissions.allow` may not hold a role's write tool (`mcp__tracker__tracker_create`, `tracker_comment`, `tracker_transition`, `wiki_publish`, `comms_post`); put it in `permissions.ask` (`mcp__<role>` and `mcp__<role>__*` are refused too). With `roles` present, `desk sync` owns the `tracker`, `wiki` and `comms` servers in `.mcp.json` and `.vscode/mcp.json`: `roles: {}` removes them all. A pinned kit without `addons/comms/mcp/server.mjs` gets no `comms` server (folder backend), and sync warns. Without `roles` it leaves both files alone, so a hand-written server of those names keeps working. |
| `tasks` | `{}` | Model and effort per task id for this desk: `{ "review": { "model": "opus", "effort": "xhigh" } }`. Sits above the kit table and below a user's file. See [User settings](settings.md#user-settings). `loadConfig` refuses invalid values. |
| `floor` | `{}` | Per task id minimums, in the same shape as `tasks`. Only raises, whichever layer the value came from. `fable` is refused: not every account has it. A `floor` that is not an object, and an entry that is not an object or has a key besides `model` and `effort`, is refused. Not a security boundary; see [User settings](settings.md#user-settings). |
| `leads` | `2` | The most leads the main session runs at once. An integer of at least 1; a bad value warns and is ignored. The user file wins. See [User settings](settings.md#user-settings). |
| `mergeWip` | `3` | How many branches with a `MERGE @` verdict may wait before `desk wt new` refuses (`--force` skips it; `merge: "review"` repos and held branches do not count). An integer of at least 1; a bad value warns and is ignored. The user file wins. See [User settings](settings.md#user-settings). |
| `permissions` | `{}` | Copied into each Claude `settings.local.json`; `allow`, `deny`, `ask` and `additionalDirectories` are merged with yours as unions. `additionalDirectories` is extended with the desk, `worktreesDir` and every plain folder. A `desk stream` run reads no settings file: it gets `deny` and `ask` as denies and `additionalDirectories` as `--add-dir` on its command line, and `allow` not at all. |
| `repos[].id` | required | Lowercase letters, digits and dashes. Used by `--repo`, todo areas and board claims. |
| `repos[].path` | required | The main checkout, or the folder. |
| `repos[].kind` | `git` | `git`: worktrees, branches, merges. `folder`: no worktrees. |
| `repos[].gh` | none | GitHub `owner/name` for the CI wait and gate, and the CI column in status. |
| `repos[].defaultBranch` | `main` | The branch that worktrees start from and merge into. |
| `repos[].branchPrefix` | `agent/` | Prefix of each worktree's branch. |
| `repos[].merge` | `direct` | `direct`: `desk wt merge` pushes the head to the default branch on `origin` and fast-forwards the local one. `review`: it opens or updates a pull request and a person merges on the server (see [Merge policy](commands.md#merge-policy)). `review` needs `kind: git`, a non-empty `branchPrefix` that `defaultBranch` does not start with, `gh` and an `origin`. Any other value is an error. |
| `repos[].worktreePrefix` | `<id>-` | Prefix of each worktree's directory name. An older desk keeps its directory names by setting this, for example `"old-"`. No prefix may start another repo's prefix (`a-` and `a-b-` are refused), so every directory names one repo. |
| `repos[].install`, `repos[].build`, `repos[].check` | empty | Shell command lines run in the worktree. Empty means the step is skipped. |
| `repos[].proveInstall` | empty | Shell command `wt prove` runs in each copy (head and base) right after `install`, for setup a claim needs that `install` does not do, for example `cd addons/comms && npm ci --ignore-scripts --no-audit --no-fund`. A non-zero exit fails the prove. Update the kit before setting it: an older kit refuses the key and every command fails. |
| `repos[].copy` | empty | Relative paths (no absolute path, no `..`) that `wt new` copies from the main checkout into the worktree before `install` and `build`, also with `--no-build`. A missing path is skipped (with a message). List gitignored paths only; anything else dirties the worktree and `wt finish` refuses it. |
| `repos[].prePush` | empty | Shell command `wt finish` and `wt rebase` run in the worktree after the diff guard, right before the push (the repo `check` runs after the push, during the CI wait); a non-zero exit refuses the push. Update the kit before setting it: an older kit refuses the key and every command fails. |
| `repos[].quickCheck` | empty | Shell command the implementer runs as its final check in place of `check`, when set. `wt finish` and `wt rebase` run it only when `finishCheck` says so. agent-desk's own is `node scripts/check.mjs --quick`. Update the kit before setting it: an older kit refuses the key and every command fails. |
| `repos[].fastLane` | empty | Shell command that decides whether a check may skip the queue. For a check whose command line equals `quickCheck` (`wt finish`, `wt rebase`, or a `wt check` whose line equals it, which a plain `wt check` does when `check` equals `quickCheck`), the kit runs `fastLane` once in the worktree as the command starts (for `wt finish`, before `prePush` and the push), with a 60 s limit and the check's `DESK_CHECK_SINCE`. Its answer counts only when the check finds every check slot taken. Exit 0 then lets the check take the one reserved fast slot (`slot-fast`) as soon as it is free, so at most one such check runs beyond `checkSlots` on the machine. Any other exit, or a timeout, leaves the check in the queue. With a slot free the check takes it and the answer is unused. agent-desk's own is `node scripts/fast-lane.mjs`, which says yes when the quick check runs only typecheck, `claude plugin validate .` and at most 6 test files. Update the kit before setting it: an older kit refuses the key and every command fails. |
| `repos[].bookkeepingCheck` | empty | The repo's fast tests of its bookkeeping docs (changelog fragments, inventory rows). The scribe runs it after writing them, and `wt finish` runs it before the push when the branch changes a bookkeeping file (`changelog.d/`, `openspec/inventory.md`, `docs/commands.md`, `test/spawn-budget.json`): a failure refuses the finish, also when the check is skipped after a clean rebase. Keep it fast, since every such finish waits for it. It runs outside a check slot, so it cannot be a guarded whole suite: agent-desk's own is the docs suite's line, `node scripts/test.mjs test/docs-check.test.mjs test/release.test.mjs test/context.test.mjs` (`node scripts/check.mjs --suite docs` refuses to run outside a slot). Update the kit before setting it: an older kit refuses the key and every command fails. |
| `repos[].rebaseTest` | empty | The repo's fast tests for a rebase that changed code: one resolved by hand, or one where a commit's patch differs from before (a `!`, `<` or `>` pair in `git range-diff`). `wt rebase`, and the rebase inside `wt finish`, run it after `bookkeepingCheck` and before `prePush` and the push, outside a check slot, with the files to test in `DESK_REBASE_PATHS`, one per line. Those are the files of the commits whose patch differs; after a rebase by hand, the range-diff compares the pushed head `origin/<branch>` with the new head. With nothing to compare (no pushed head, no pairs), it hands over every file of the branch's diff. A failure prints the step's log and `rebase test failed: fix the resolution, then run desk wt rebase <slug>`; nothing is pushed, no slot is taken and no `check` line is posted. A clean rebase runs nothing; empty runs nothing. agent-desk's own is `node scripts/check.mjs --rebase`: the quick check's test selection for those files without typecheck or the comms add-on, and only `test/spawn-budget.test.mjs` when the selection is the whole suite. Update the kit before setting it: an older kit refuses the key and every command fails. |
| `repos[].finishCheck` | `full` | Which local check `wt finish` and `wt rebase` run: `full` runs `check`; `quick` runs `quickCheck` (`check` when it is empty); `first-full` runs `check` until the slug has a `check <sha> passed (full)` line on the board (a bare `passed` line from an older kit counts too), then `quickCheck`. A quick run posts `check <sha7> queued (quick)`, then `running (quick)` once it holds a slot, then `passed (quick)` or `failed (quick)`; a full run's lines end in ` (full)`. The merge gate reads both suffixes, and bare lines from older kits. Other values are refused. |
| `repos[].wholeCheck` | `branch` | `branch`: every branch runs the full check. `batch`: the kit passes `DESK_WHOLE_CHECK=batch` to the repo's check, which decides what a branch runs, and `desk wt whole` runs the full check on the default branch once `wholeAfter` merges have landed since the last pass (the direct `desk wt merge` that lands the last of them starts it). `batch` needs `gh` (CI judges the whole pass); without it, and for any other value, the config is refused naming the repo. Update the kit before setting it: an older kit refuses the key and every command fails. |
| `repos[].wholeAfter` | `5` | With `wholeCheck: batch`: merges allowed after the last whole pass before `desk wt merge` refuses. The direct merge that reaches the count (not a `merge: "review"` one) starts `desk wt whole` on the new head in the background (log in `<scratch>/whole-start.log`), so the run is under way before the next merge tries. An integer of at least 1; `0`, `1.5` and `"5"` are refused naming the repo. Update the kit before setting it. |
| `repos[].waveWait` | `15` | Minutes a lone ready branch waits in `desk wt merge --ready` for another branch to become ready, so the two share one whole check run. It waits only in a repo with `wholeCheck: "batch"` that stacks (a `check`, `gh`, an origin, `merge` not `"review"`), while another branch of the repo that is not held holds an open claim, and while its verdict is younger than `waveWait` minutes. Then nothing of that repo merges, the command prints `wave waits: <slug> ready <n> min, <k> open in <repo> (waveWait <m>): run desk wt merge --ready again after <HH:MM>`, and the exit code stays 0. `0` never waits. An integer of at least 0; `-1`, `1.5` and `"15"` are refused naming the repo. Update the kit before setting it. |
| `repos[].critical` | `[]` | Globs of repo-relative paths whose change needs a stricter review. `desk lenses` prints a `critical` line when the diff touches one; the orchestrator then runs the main reviewer at `review-sensitive` and a structure pass, and `post-review` lists the paths under `## Needs eyes`. `**` matches across `/` (`**/` also zero directories), `*` and `?` stay within one segment, anything else is literal and case-sensitive; no `{a,b}`, `[abc]` or `!`. Set here only, never from a repo's own tree. A value that is not a list of strings is ignored and `desk check` warns. Update the kit before setting it: an older kit refuses the key and every command fails. |
| `repos[].carryPaths` | `[]` | Globs of bookkeeping paths, such as a spec archive folder (`["openspec/**"]`). When every commit since the reviewed head only touches these paths, `desk wt finish` still runs its check and, once the check passes, carries that head's `MERGE` to the new head, so no new review round is needed. Only the verdict is carried: the CI gate and the other merge gates still judge the new head. The glob rules are those of `critical`. A glob that matches every path (`**`, `*`, `**/*`, `?`, `*/*`, `**/*.*`) is refused, and so is a value that is not a list of non-empty strings: the config does not load, because a wrong glob would carry a review over code. Set here only, never from a repo's own tree or the user settings file. Empty (the default) carries nothing. Update the kit before setting it: an older kit refuses the key and every command fails. |
| `repos[].portBase` | absent | A whole number from 1024 to 65000. With it, `desk wt new` gives each worktree of the repo a block of 10 ports: the lowest `portBase + 10n` that no other worktree of the desk (in any repo with a `portBase`) holds. The block is kept in the branch's git config (`branch.<branch>.deskPort`), printed as `, port <p>` on the Ready line, and passed to every step desk runs in the worktree (install, build, every check, `prePush`, `teardown`) as `DESK_PORT` (the first port of the block). The kit does not probe the machine: a port another program holds is the repo's to handle. An agent's shell learns the port from the Ready line or from `git config branch.<branch>.deskPort`. |
| `repos[].teardown` | empty | Shell command `desk wt remove` and `desk wt discard` run in the worktree just before it goes, to stop what the worktree started (a dev server, a container). It gets `DESK_SLUG` and, with `portBase`, `DESK_PORT`. It has 60 seconds. It is skipped in a `--pr` worktree. Since git will not remove a worktree with modified or untracked files, `desk wt remove` (and `wt merge`) refuses such a worktree before the teardown runs. A failure or a timeout only warns, and the removal goes on. |
| `repos[].workflow` | `{}` | Spec workflow phases of a repo, as text the start-context hook shows agents: `propose`, `apply`, `closeOut`, `check`. A repo with an `openspec/` folder gets the OpenSpec defaults; keys here replace them one by one and `""` drops a phase. Must be an object of strings. Update the kit before setting it: an older kit refuses the key and every command fails. |

### Profile, add-ons and roles

```json
"profile": "research",
"addons": ["comms"],
"roles": {
  "tracker": { "command": "node", "args": ["C:/adapters/jira/server.mjs"] },
  "wiki":    { "command": "node", "args": ["C:/my-company-wiki/server.mjs"], "env": { "WIKI_URL": "${WIKI_URL}" } },
  "comms":   { "backend": "folder", "root": "//fileserver/team/comms", "channel": "suite" }
}
```

Values are commands, paths and `${VAR}` references, never secrets: the server reads the secret from the
environment. `desk sync` writes each role as an MCP server named after the role (`.mcp.json` for Claude,
`.vscode/mcp.json` for Copilot), its read tools into `permissions.allow` and its write tools into
`permissions.ask` only. See [MCP contract](mcp-contract.md).

### Many repos, local repos and plain folders

| Entry | Worktrees | Push and fetch | CI | Status shows |
|---|---|---|---|---|
| git repo with `gh` | yes | yes | waited on and gated | the run's result |
| git repo, no `gh` | yes | yes, if `origin` exists | none | `CI -` |
| git repo, no `origin` remote | yes | none | none | `CI -` |
| `kind: "folder"` | none; `wt` refuses | none | none | listed under Roots |

**git repo, no `gh`.** `finish` still runs `check` and pushes, but there is no CI wait. `merge`
skips the CI gate and still pushes.

**git repo, no `origin` remote.** It works as a local-only repo:

- `finish` runs `check` only.
- `merge` fast-forwards the local default branch.
- Branches start from the local default branch.

**`kind: "folder"`.** A plain folder, with or without git. It is:

- listed in the `.code-workspace`
- readable from every checkout (added to `additionalDirectories`)
- usable as a todo area

It gets no settings file.

**Several repos at once:**

- **Slugs are desk-wide.** `wt new` refuses a slug that is already open in another repo. Directory
  names stay `<worktreePrefix><slug>`.
- **`--repo` is required** when a command cannot tell which repo you mean: `wt new` with several git
  repos, or `todo add` with several repos. Other `wt` commands find the repo from the open
  worktree.
- **Board claims** carry `repo`. A claim without it means the first repo. Todo area `repo` (from
  older single-repo desks) also means the first repo.

