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
      "branchPrefix": "agent/", "worktreePrefix": "app-", "install": "npm ci", "build": "npm run build", "check": "npm test", "prePush": "", "quickCheck": "", "bookkeepingCheck": "", "critical": ["db/**"], "workflow": { "check": "npm run spec:check" } },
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
| `outputStyle` | `"Concise"` | Claude output style. `desk sync` writes it as `outputStyle` into every `settings.local.json` it writes, so main and headless (`desk stream`) sessions use it, and subagents (which ignore output styles) get a one-line "reply concisely" rule when it is `Concise`. `""` writes nothing and removes an `outputStyle` an earlier sync wrote (one you set yourself stays). Must be a string. |
| `checkTimeout` | `3600` | Seconds `desk wt finish` lets the repo `check` and `prePush` run before it kills them and their process tree. A number of at least 1; `DESK_CHECK_TIMEOUT` wins when set. `desk check` keeps its own 900 s per step. |
| `checkSlots` | `2` | How many repo checks `desk wt finish` runs at once on this machine (`desk wt check` and the agents' full-suite runs take slots too), counted across every desk. A further check waits for a free slot and prints `waiting for a check slot (held by <slug>, <n> min)` about once a minute; the wait does not count toward `checkTimeout`. A slot whose process died is freed. An integer of at least 1. The slots are files in `agent-desk-check-slots` under the system temp folder, or in `DESK_CHECK_SLOTS_DIR` when set. A waiting check leaves a `wait-<pid>` file there until it takes a slot or exits. |
| `streamTools` | absent (kit default) | The permission rules a `desk stream` run may use, passed as `--allowedTools`; `--tools` gets each rule's tool name once (the part before `(`, `mcp__` names left out). The kit default is `Read`, `Grep`, `Glob`, `Edit`, `Write`, `Agent`, `Skill`, `TodoWrite`, `Bash(git *)`, `Bash(npm *)` and `Bash(node *)`. A list replaces that default, so name every rule a stream needs (`Bash(gh *)`, `Bash(openspec *)`, ...). `Bash(./desk *)` and `Bash(<desk folder>/desk *)` are always added. `[]` loads, but `desk stream` then refuses. An array of non-empty strings. The allow rules in the desk's and the user's Claude settings still add to these: see [Streams](commands.md#streams). |
| `streamEnv` | absent | Variable names added to the `desk stream` child's env allowlist (`JAVA_HOME`, `GOPATH`, ...), compared without case. `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN`, `GITHUB_ENTERPRISE_TOKEN` and `DESK_TEAM_TOKEN` never pass, even when listed. An array of non-empty strings. See [Environment variables](settings.md#environment-variables). |
| `profile` | absent | `developer` or `research`: which plugin set the desk uses. Absent stays absent; any other value is refused, also by hooks. |
| `addons` | absent | Unique add-ons to turn on; only `comms` exists. Anything else, or a repeat, is refused. |
| `roles` | absent | MCP servers per role, keys `tracker`, `wiki`, `comms` only. `tracker` and `wiki`: `{ "command": "node", "args": [...], "env": { "NAME": "value" } }` (`command` required, env values strings). `comms`: `{ "backend": "folder", "root": "../comms" }` or `{ "backend": "http", "url": "https://..." }`, optional `board`; needs `"comms"` in `addons`, and `root` resolves against the desk folder. No literal secret in any value: use a `"${VAR}"` reference (a value that matches the secret patterns is refused, naming the role only). With `roles` set, `permissions.allow` may not hold a role's write tool (`mcp__tracker__tracker_create`, `tracker_comment`, `wiki_publish`, `comms_post`); put it in `permissions.ask` (`mcp__<role>` and `mcp__<role>__*` are refused too). With `roles` present, `desk sync` owns the `tracker`, `wiki` and `comms` servers in `.mcp.json` and `.vscode/mcp.json`: `roles: {}` removes them all. A pinned kit without `addons/comms/mcp/server.mjs` gets no `comms` server, and sync warns. Without `roles` it leaves both files alone, so a hand-written server of those names keeps working. |
| `tasks` | `{}` | Model and effort per task id for this desk: `{ "review": { "model": "opus", "effort": "xhigh" } }`. Sits above the kit table and below a user's file. See [User settings](settings.md#user-settings). `loadConfig` refuses invalid values. |
| `floor` | `{}` | Per task id minimums, in the same shape as `tasks`. Only raises, whichever layer the value came from. `fable` is refused: not every account has it. A `floor` that is not an object, and an entry that is not an object or has a key besides `model` and `effort`, is refused. Not a security boundary; see [User settings](settings.md#user-settings). |
| `leads` | `2` | The most leads the main session runs at once. An integer of at least 1; a bad value warns and is ignored. The user file wins. See [User settings](settings.md#user-settings). |
| `mergeWip` | `3` | How many branches with a `MERGE @` verdict may wait before `desk wt new` refuses (`--force` skips it; `merge: "review"` repos do not count). An integer of at least 1; a bad value warns and is ignored. The user file wins. See [User settings](settings.md#user-settings). |
| `permissions` | `{}` | Copied into each Claude `settings.local.json`; `allow`, `deny`, `ask` and `additionalDirectories` are merged with yours as unions. `additionalDirectories` is extended with the desk, `worktreesDir` and every plain folder. |
| `repos[].id` | required | Lowercase letters, digits and dashes. Used by `--repo`, todo areas and board claims. |
| `repos[].path` | required | The main checkout, or the folder. |
| `repos[].kind` | `git` | `git`: worktrees, branches, merges. `folder`: no worktrees. |
| `repos[].gh` | none | GitHub `owner/name` for the CI wait and gate, and the CI column in status. |
| `repos[].defaultBranch` | `main` | The branch that worktrees start from and merge into. |
| `repos[].branchPrefix` | `agent/` | Prefix of each worktree's branch. |
| `repos[].merge` | `direct` | `direct`: `desk wt merge` pushes the head to the default branch on `origin` and fast-forwards the local one. `review`: it opens or updates a pull request and a person merges on the server (see [Merge policy](commands.md#merge-policy)). `review` needs `kind: git`, a non-empty `branchPrefix` that `defaultBranch` does not start with, `gh` and an `origin`. Any other value is an error. |
| `repos[].worktreePrefix` | `<id>-` | Prefix of each worktree's directory name. An older desk keeps its directory names by setting this, for example `"old-"`. No prefix may start another repo's prefix (`a-` and `a-b-` are refused), so every directory names one repo. |
| `repos[].install`, `repos[].build`, `repos[].check` | empty | Shell command lines run in the worktree. Empty means the step is skipped. |
| `repos[].copy` | empty | Relative paths (no absolute path, no `..`) that `wt new` copies from the main checkout into the worktree before `install` and `build`, also with `--no-build`. A missing path is skipped (with a message). List gitignored paths only; anything else dirties the worktree and `wt finish` refuses it. |
| `repos[].prePush` | empty | Shell command `wt finish` and `wt rebase` run in the worktree after the diff guard, right before the push (the repo `check` runs after the push, during the CI wait); a non-zero exit refuses the push. Update the kit before setting it: an older kit refuses the key and every command fails. |
| `repos[].quickCheck` | empty | Shell command the implementer runs as its final check in place of `check`, when set. `wt finish` and `wt rebase` run it only when `finishCheck` says so. agent-desk's own is `node scripts/check.mjs --quick`. Update the kit before setting it: an older kit refuses the key and every command fails. |
| `repos[].bookkeepingCheck` | empty | The repo's fast tests of its bookkeeping docs (changelog fragments, inventory rows). The scribe runs it after writing them and the lead runs it before `wt finish`; no `desk` command runs it. agent-desk's own is `node scripts/check.mjs --suite docs`. Update the kit before setting it: an older kit refuses the key and every command fails. |
| `repos[].finishCheck` | `full` | Which local check `wt finish` and `wt rebase` run: `full` runs `check`; `quick` runs `quickCheck` (`check` when it is empty); `first-full` runs `check` until the slug has a `check <sha> passed (full)` line on the board (a bare `passed` line from an older kit counts too), then `quickCheck`. A quick run posts `check <sha7> running (quick)` then `passed (quick)` or `failed (quick)`; a full run's lines end in ` (full)`. The merge gate reads both suffixes, and bare lines from older kits. Other values are refused. |
| `repos[].critical` | `[]` | Globs of repo-relative paths whose change needs a stricter review. `desk lenses` prints a `critical` line when the diff touches one; the orchestrator then runs the main reviewer at `review-sensitive` and a structure pass, and `post-review` lists the paths under `## Should look`. `**` matches across `/` (`**/` also zero directories), `*` and `?` stay within one segment, anything else is literal and case-sensitive; no `{a,b}`, `[abc]` or `!`. Set here only, never from a repo's own tree. A value that is not a list of strings is ignored and `desk check` warns. Update the kit before setting it: an older kit refuses the key and every command fails. |
| `repos[].workflow` | `{}` | Spec workflow phases of a repo, as text the start-context hook shows agents: `propose`, `apply`, `closeOut`, `check`. A repo with an `openspec/` folder gets the OpenSpec defaults; keys here replace them one by one and `""` drops a phase. Must be an object of strings. Update the kit before setting it: an older kit refuses the key and every command fails. |

### Profile, add-ons and roles

```json
"profile": "research",
"addons": ["comms"],
"roles": {
  "tracker": { "command": "node", "args": ["C:/adapters/jira/server.mjs"] },
  "wiki":    { "command": "node", "args": ["C:/my-company-wiki/server.mjs"], "env": { "WIKI_URL": "${WIKI_URL}" } },
  "comms":   { "backend": "folder", "root": "//fileserver/team/comms", "board": "suite" }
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

