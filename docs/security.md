# Security

What agent-desk protects, what leaves your machine, how to harden it, and what is still open.
Each statement is about the code in the development repository; where a control is missing, this page says so.
The CI workflows (`.github/`) and the comms add-on's service, infrastructure and tests live in the development repo only:
the published kit does not ship them (`KEEP` in `scripts/release.mjs`), so those parts apply if you run the development repo.
The published kit, the npm package and the VS Code extension carry only the add-on's client: the files under
`addons/comms/core/` and `addons/comms/mcp/` that the root `package.json` `files` names, with the add-on's `package.json`,
lock and README.
To report a vulnerability, see [SECURITY.md](../SECURITY.md).

The kit coordinates coding agents. It is not a sandbox: an agent session can do whatever its own
Claude Code or Copilot permissions allow, and the kit adds checks on top.

On this page, **the mod** means the hooks of the agent-desk Claude Code plugin (`hooks/`). Claude Code
loads them only when function hooks are on (`CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1`, see
[install](install.md#claude-code-plugin)). No Copilot session, and no Claude Code session without the
plugin or with function hooks off, has any of the mod's controls. Redaction and the verdict stamp
run in any session with the mod; the merge guard, the edit guard, the spawn tier guard, the review rebase guard and the Desk pane run only in a desk session.

## Threat model

| Actor | Trusted with | What stops misuse | What does not |
|---|---|---|---|
| Owner | Everything: config, rulings, merges | Nothing; the owner is the root of trust | - |
| Agents and subagents (interactive) | Edit and run commands in a worktree, post to the board | The host tool's permission rules; the merge guard (the mod, in a desk session), only on `merge: "review"` repos; the verdict stamp (the mod): of the MERGE verdicts posted from Claude Code, `desk wt merge` counts only a reviewer's, a verifier's or the main session's ([Merge control](#merge-control)); in `desk wt finish`, the diff guard warns when the branch adds `ts-ignore`, `ts-expect-error` or `eslint-disable`, an empty catch or a skipped test, or deletes a test file or assertions (`lib/guard.mjs`), which is not a security scan. (Redaction, in the mod only, masks known secret shapes, email addresses and public IP addresses in the typed prompt and in tool results, and secret shapes in the first message's context blocks; a tool call's `context` (notes a settings hook attaches) goes back unscrubbed; it puts the real values back into most tool calls (Bash, Write, Edit, MCP), so it does not stop misuse.) | Any command the permission rules allow. The merge guard is a best-effort parse ([Merge control](#merge-control)). The verdict stamp stops a lead posting its own MERGE by mistake, not an agent set on it; agents can write rulings ([Known limits](#known-limits)) |
| Headless streams (`desk stream`) | The same, unattended, as a headless Claude Code session | `--permission-mode dontAsk`, a tool allowlist, a required budget, a turn cap, an env allowlist (`lib/stream.mjs`); a Bash gate hook (`scripts/stream-gate.mjs`) that accepts only a small grammar (ASCII words, `'...'`, `"..."` with only `$NAME` or `${NAME}`, `;` `&&` `||` `|` and newlines between commands, `2>&1` and no other redirect, so no file or `/dev/tcp` target) and refuses any command part no `Bash(...)` rule matches, Claude Code's built-in read-only commands included; a command word holding `=` matches no rule (a safe assignment such as `LANG=C` is dropped only before the first wrapper, since after `nohup` or `time` bash runs it as the program), a `Bash` rule whose first word is empty, blanks only or holds `*` (`Bash`, `Bash(*)`, `Bash(* x)`, `Bash(:*)`), or that holds `,`, matches nothing and `desk stream` refuses it in `streamTools`, as it does any entry holding `,` or a blank outside its parentheses, a desk folder with a blank gets no `Bash(<desk folder>/desk *)` rule since its words would split, a launcher (`env`, `bash`, `xargs`, `sudo`, ...) matches only a rule that starts with it, and a relative command word (`./desk`) passes only in the folder the stream started in, since Bash keeps a `cd` between calls; two exemptions: a `cd` with at most one argument and no redirect passes without a rule, and the `cat` in Claude Code's commit form `"$(cat <<'EOF' ... EOF` + `)"` makes no command part of its own; the stream's own session is stamped `stream`, so its own MERGE does not count | The default allowlist has `Bash(git *)`, `Bash(npm *)` and `Bash(node *)`, which can run arbitrary code. A stream given `Edit` or `Write` can rewrite the desk shim `<desk folder>/desk`, which `Bash(./desk *)` then runs (follow-up T-1174). The stream loads no settings file and no MCP server outside `<desk folder>/.mcp.json`, so settings allow rules do not widen `streamTools`; but deny and ask rules kept only in your `~/.claude/settings.json`, the desk's shared `.claude/settings.json` or the desk-local settings do not reach it either. Only `desk.config.json` `permissions.deny` and `permissions.ask` and the role write tools do, all as denies, since nobody is there to answer an ask. The child keeps your stored `gh` login, git credential helper and `SSH_AUTH_SOCK`, since it pushes |
| Teammates on a shared comms channel | Read and post channel lines | On the HTTP backend only: sign-in at the team's OpenID Connect provider (the server checks the access token on every request), membership by identity or provider group, automation tokens for bots (one channel, at most 30 days, stored hashed), and channel isolation (`addons/comms/service`). The folder backend has no auth. `desk wt merge` reads only the desk's local `board.jsonl`, not the shared channel | Agents read channel text; a member can post any line kind the server allows, `verdict` and `merged` included by default ([Known limits](#known-limits)) |
| CI runners | Run the pushed branch's own workflow | Read-only token (except the image job's `packages: write`), no persisted credentials, pinned actions, a workflow-file condition against fork PRs, which a fork PR can edit ([CI](#ci)) | A self-hosted runner shares the machine with its owner's account ([Known limits](#known-limits)) |
| The comms server | Holds channel text and automation token hashes | HTTP backend only: rate limits per caller (posts and reads per minute, channel creates per identity per UTC day) and, in the AWS Terraform deploy only (`addons/comms/infra/main.tf`), a reserved-concurrency cap. The Docker image and `local-server.mjs` have no cap | It sees every channel line in plain text |
| The model provider | Sees prompts, file contents and tool output | Your Claude Code or Copilot terms; redaction of known secret shapes (the mod only) | The kit does not redact a Copilot session or a Claude Code session without the mod. Redaction is pattern based and has gaps; a tool call's `context` from a settings hook is not scrubbed |

## Data flow and egress

| What leaves | Where to | Control |
|---|---|---|
| Prompts, file contents, tool results | The model provider, through Claude Code or Copilot | The host tool's settings and policy. The redaction mod (`hooks/redact.ts`) masks known secret shapes, only in sessions with the mod |
| Commits and branches | `origin` and other git remotes | Your git credentials; server branch protection. `desk wt finish` and `desk wt rebase` push the branch to `origin`; on a `direct` repo `desk wt merge` pushes the default branch |
| CI, PR, rate-limit and branch-protection queries; PR create and update | GitHub API, through `gh` (`lib/common.mjs`, `lib/status.mjs`, `lib/wt-merge.mjs`, `lib/wt-ci.mjs`, `lib/check.mjs`) | Your `gh` login. The PR body holds the verdict sha and reviewer, the newest `pr:` todo note, the accept claim names and commands, the diff stat, a findings file and the branch's commit subjects, with the first todo's summary or title as the PR title and no `why`; refused if shaped like a secret (`prBody`, `lib/pr-body.mjs`); see the paragraph below the table |
| Channel posts | The comms server's remote `/mcp` endpoint at `services.comms.url` (HTTP backend), or the folder at `services.comms.root` (`DESK_COMMS_ROOT`, folder backend), a synced or network folder the team shares | HTTP: the signed-in person's access token, which the host tool gets through OAuth; `desk sync` writes no token into `.mcp.json` or `.vscode/mcp.json`. Folder: only the folder's file permissions. Redaction keeps placeholders in `comms_post` (`hooks/redact.ts`). The stdio server refuses a post that looks like a secret (`hasSecret`, `addons/comms/mcp/server.mjs`); the remote service refuses such a post on `POST /posts` and `/mcp` (`addons/comms/service/handler.mjs`) and says so on `/health` (`"scan": 1`). With the http backend, `desk sync` applies `services.comms.writes: "allow"` only when the service's `/health` reports that scan, since with the prompt gone the scan is the control ([Service writes without a prompt](#service-writes-without-a-prompt)) |
| Update check | `git ls-remote --tags --refs` against the public release repo, at most every 6 hours when `desk status` runs without `--cached` or `--watch`, every 5 minutes while it fails (`lib/status.mjs`). The Desk pane (the mod) runs such a `desk status` every minute in every interactive desk session, or one a host surface attaches to, whether or not the pane is shown; the VS Code extension's sidebar does so while visible (hidden, it runs `--cached`). So the check runs without anyone typing a command | No setting turns it off. It sends a git protocol request, no desk data |
| Package installs | The package registries your package managers use, and GitHub | `desk init` runs `npm install` in the desk (`--no-install` skips it), which fetches the kit from GitHub (a `github:` pin in `package.json`, `lib/init.mjs`). `desk wt new` runs the repo's `install` command, then its `build` unless `--no-build`; a `--pr` worktree runs neither (`lib/init.mjs`, `lib/wt.mjs`) |
| Release publish | The public repository and a GitHub release with the VS Code extension's `.vsix`, from `scripts/release.mjs publish`, which fetches a pinned `@vscode/vsce` through `npx` | An allowlist (`KEEP`), a private-names check and a secret scan before the push, and a `SHA256SUMS` file beside the vsix. No attestation |
| Tracker and wiki role MCP servers | An outside tracker or wiki, through `tracker_create`, `tracker_comment`, `tracker_transition` and the other write tools | Redaction keeps placeholders in every tracker and wiki tool and every write tool, bare or as `mcp__<server>__<tool>` (`hooks/roletools.mjs`, kept equal to `lib/adapter.mjs` by a test). The one control on a raw value, in Claude Code only: `desk sync` puts write tools in `permissions.ask` (`lib/sync.mjs`; `lib/config.mjs` only validates), or in `allow` for a service with `"writes": "allow"`, which then has no such control ([Service writes without a prompt](#service-writes-without-a-prompt)). Copilot gets the same servers in `.vscode/mcp.json` with no ask rule from the desk. No secret scan |
| Ruling, owner-decision preview, role config and PR body text | `decisions.jsonl`, `todo.jsonl`, `desk.config.json`, the PR, then wherever the desk repo is pushed | Text that looks like a secret is refused (`hasSecret`) only in rulings (`lib/decide.mjs`, `vscode/desk.js`), owner-decision `--preview` rows (`lib/todo.mjs`), ticket titles, sources and notes (`lib/ticket.mjs`) and the PR body (`lib/wt-merge.mjs`). `desk init` refuses a `services.*` value that looks like a secret before it writes the config; a hand edit is not stopped: it makes every desk command fail when the config loads (`lib/config.mjs`), but it is already on disk and git can commit it. Todo titles, notes, why and options and board text are not scanned |
| Teammate PR review | The teammate's pull request on GitHub, through `gh api`, from the `post-review` skill | The skill tells the agent to show the owner the full text, post only after an explicit yes in the session, never post from a session with no owner present, and stop when the text holds a `[REDACTED-` marker. Nothing enforces this, and there is no secret scan |
| Owner ping | The `notifyUrl` user setting, when set: one POST per new owner decision from `desk status --watch` (`lib/notify.mjs`) | The only outbound request the CLI makes itself. It sends the todo id and the title cut at 120 characters, the id alone when `hasSecret` matches. The URL is a credential: it lives in the user file only and no output shows more than its host |
| Stream scratch logs | A local scratch folder | None; they are raw, so do not share them |

On a `merge: "review"` repo the PR carries the newest `pr:` todo note, the accept claims (name, command, retire reason) and the first todo's summary or title as its title, to a server the desk does not own. No other note and no `why` goes in. A todo id in the note, the title or a live claim name is refused. The secret check (`hasSecret`) catches key shapes, not customer or host names, and the repo's name check runs before a push, not on a PR body. Keep names and hosts out of `pr:` notes, todo titles, summaries and claims on such a repo.

`desk comms` keeps its refresh token in `comms-session.json` beside the user settings file, and desk processes refresh
it one at a time. Each holds `comms-session.json.lock` (`addons/comms/core/lock.mjs`) while it reads the token, spends
it and stores the new one. Sign-in and sign-out wait for the same lock. Without it, two commands could spend one
rotated token, and a provider that detects reuse would end the session. The lock file holds a random value, never a
token, with mode 0600 on Linux and macOS. A lock older than 30 seconds was left by a process that died, and the next
command removes it. A command that has waited 40 seconds gives up and leaves the session file alone: a refresh returns
no token, and `desk comms signout` exits 1 and asks you to try again. The VS Code extension keeps its token in VS
Code's secret storage and takes the same kind of lock, `comms-session.lock` in the extension's global storage folder,
which every local window shares, whatever its VS Code profile. Windows refresh, sign in and sign out one at a time,
so a sign-out in window B waits for a refresh in window A to store its new token, then deletes it, and every window ends signed out. The
other windows drop their access token when they hear the storage change; until then a request from them can still
carry it. A window that has waited 40 seconds gives up and says another VS Code window holds the lock. Two limits
remain. Windows whose extension host runs on another machine or as another user (Remote SSH, WSL, a container) have
their own global storage and do not share the lock file, so between such windows a refresh can still store its token
after a sign-out deleted it. And a window that crashed while holding the lock makes the next window wait until the lock
is 30 seconds old.

## Hardening guide

### Managed settings for Claude Code

Managed settings outrank project and user settings. Deny edits there of the files that carry the
desk's controls: the config, the settings, the agent rules, the MCP server files, the kit the desk
runs (`<desk>/node_modules/agent-desk`, which holds `desk wt merge`'s gates, `desk sync` and the hook
that delivers the agent rules), the installed plugin (the mod runs from there: the merge guard, the
verdict stamp, redaction, the edit guard and the Desk pane), your user settings `~/.claude/settings.json`
(its `enabledPlugins` can turn the plugin off, its `env` sets variables for every session, and its
allow rules add to every session's), and the `.claude/settings*.json` that `desk sync` writes into every repo
checkout and worktree. Those synced files hold the `permissions.ask` rule on role write tools (in
`allow` instead for a service with `"writes": "allow"`), so put
that rule in managed settings too. This is Claude Code's permission syntax; check it against your
version. An `Edit(...)` rule covers all of Claude Code's file-edit tools, `Write` included. Use absolute
`//...` paths, as the kit does for its own deny (`lib/sync.mjs`); an unanchored `**/` pattern matches
any file of that name, in any folder.

```json
{
  "env": {
    "CLAUDE_CODE_ENABLE_FUNCTION_HOOKS": "1"
  },
  "permissions": {
    "deny": [
      "Edit(//c/path/to/desk/desk.config.json)",
      "Edit(//c/path/to/desk/.claude/settings*.json)",
      "Edit(//c/path/to/desk/agent-rules.md)",
      "Edit(//c/path/to/desk/.mcp.json)",
      "Edit(//c/path/to/desk/.vscode/mcp.json)",
      "Edit(//c/path/to/desk/node_modules/agent-desk/**)",
      "Edit(//c/path/to/repo/.claude/settings*.json)",
      "Edit(//c/path/to/worktrees/**/.claude/settings*.json)",
      "Edit(//c/path/to/claude-config/settings*.json)",
      "Edit(//c/path/to/claude-config/plugins/**)"
    ],
    "ask": [
      "mcp__<role>__<write tool>"
    ]
  }
}
```

Replace `//c/path/to/desk` with your desk folder, `//c/path/to/repo` with each repo checkout (one rule
per repo), `//c/path/to/worktrees` with the worktrees folder and `//c/path/to/claude-config` with
Claude Code's config folder (`~/.claude`, or `CLAUDE_CONFIG_DIR` when set; installed plugins live in
its `plugins` folder). On Windows the drive letter is lower case, as in `//c/...`. List each role write
tool that `desk sync` puts in `ask`, for example `mcp__tracker__tracker_create`. The `env` entry turns
function hooks on, so the mod loads; check that your version reads this variable from settings `env`,
and if it does not, set it in the environment that starts Claude Code.

Without it, `desk sync` writes an `Edit(...)` deny on `desk.config.json`, which covers Claude Code's
file-edit tools, and only on a desk with a `review` repo (`lib/sync.mjs`). Writes through Bash or
PowerShell get past both that deny and the managed-settings recipe above.

### Service writes without a prompt

`"writes": "allow"` on a `services` entry in `desk.config.json` makes `desk sync` put that service's
write tools in `permissions.allow`, so Claude Code runs them with no prompt, in the desk folder, every
checkout and every worktree, subagents included. An agent can then post to the team channel, or write
to the tracker or wiki, with no person seeing it first, and prompt injection in text it read (a ticket,
a web page, a channel post) can reach the channel that way. Redaction still runs on every write tool,
and `desk stream` still refuses them all. Use it for `comms` only. With the http backend, a full `desk sync`
reads the service's `/health` (no token, no redirect followed, 5 seconds) and applies `"allow"` only when it
answers `"scan"` of 1 or more, meaning the service refuses a post that looks like a secret. Otherwise `comms_post`
stays in `permissions.ask`, an earlier `allow` is taken back, and sync prints `writes  comms: "allow" not applied:
...` with the fix: redeploy the service. `desk wt new` and `desk sync <checkout>` make no request: they follow
the verdict of the last full sync, recorded with the service URL. A full sync that does not get the scan reported
drops that record first, even when it fails later. `desk comms doctor` fails its health row on the same fault, and
its server entry row, which `desk status` also shows, fails while no recorded full sync got the scan. `scan` is the service's own word: it tells an old deployment from a new one, not an honest service
from a hostile one, and whoever controls `services.comms.url` controls the channel anyway. A post is at most 300 characters, to
the team's own channel, while a tracker or wiki write reaches a system other people read. An agent that
may edit `desk.config.json` and run `desk sync` can set the key itself; an `ask` rule in managed
settings is the control a desk cannot override.

### Merge policy

Set `"merge": "review"` on every repo in `desk.config.json`, not `direct`. Then `desk wt merge`
opens a pull request and stops, and a person merges on the server. `direct` pushes the default
branch from the developer's machine. `desk init` writes no `merge` key, so `direct` is the default; check your config, it does not choose `review` for you.

### Streams

- A budget is required (`--budget <usd>` or `budgetUsd:` in the task file); without one nothing starts.
- `streamTools` in `desk.config.json` replaces the default tool list. Narrow it, for example
  `Bash(git status)` instead of `Bash(git *)`. An empty list is refused, and so is a `Bash` rule whose first word
  is empty or holds `*` (`Bash`, `Bash(*)`, `Bash(* x)`, `Bash(git* *)`, `Bash(:*)`): it would take any command,
  shell builtins such as `let`, `trap` and `coproc` included. `Bash(./desk *)` and the
  desk's own `desk` shim are always added; a board post runs as written under them, and the mod stamps
  it after the call. This list is not the whole boundary: it is passed as
  `--allowedTools` and `--tools` only, so allow rules in the desk's `.claude/settings.json` and
  `settings.local.json` and in your `~/.claude/settings.json` still add to it, and MCP servers are not
  cut by `--tools` ([commands.md](commands.md)). Keep settings allow lists to patterns, never a bare `Bash`.
  The child also keeps your stored `gh` login, git credential helper and `SSH_AUTH_SOCK`, since it pushes.
- The Bash gate is what keeps Claude Code's built-in read-only commands (`whoami`, `docker ps`, `ls`, `cat`) inside
  `streamTools`. It has limits: a gate hook that times out, or a `node` that does not start, lets the call through; and
  the gate script sits in the kit, which a stream can edit (`Edit`, `Bash(node *)`) when the kit is under any folder the stream gets (`--add-dir`).
- `streamEnv` adds variable names to the child's env allowlist. `GH_TOKEN`, `GITHUB_TOKEN`,
  `GH_ENTERPRISE_TOKEN`, `GITHUB_ENTERPRISE_TOKEN`, `DESK_TEAM_TOKEN` and `NODE_OPTIONS` never pass, even when listed.
  The caller's `AGENT_DESK_AGENT` never passes either: the child gets `stream`.
- `CLAUDE_*` and `ANTHROPIC_*` variables pass, except the calling session's own ids, socket and messaging token (`ENV_DENY`), because the child needs its model credentials.
  `AWS_*` or `GOOGLE_*` pass only when the caller runs Claude on Bedrock or Vertex.
- `desk stream <slug> <task> --budget <usd> --dry-run` prints the exact arguments and env names.

### CI

`.github/workflows/ci.yml` and `image.yml` (development repo only; `.github/` is not published) set:

- `permissions: contents: read` at the top; the image job adds `packages: write`;
- `persist-credentials: false` on every checkout;
- every action pinned to a commit sha;
- a workflow-file condition (`if:` in `ci.yml`) that skips a fork pull request on the private repo. It is not a guarantee: a fork PR supplies its own copy of the workflow file;
- the image job runs only in the private dev repo, on its own runner, under `environment: image`.

The real barriers are the repo's fork-PR workflow approval setting and never registering a self-hosted runner on a public repo. The kit cannot check the matching GitHub settings (fork workflow approval, default token
permissions, required reviewers on the `image` environment); set them.

## Merge control

**Agents run under your own `gh` login and git credentials. If that login is an admin of the repo,
branch protection does not bind your agents:** an agent can merge with `gh pr merge --admin`, push
straight to a branch protected on the server, or change or delete the rule through `gh api`. This is
a known, accepted limit. Beyond the best-effort merge guard below, which on a `review` repo refuses
`gh pr merge` and a push to a branch outside `branchPrefix`, nothing in the kit stops it. The remedy
is to have agents push with a credential that has no admin rights on the repo.

The real merge control is **server-side branch protection** on the default branch and every release
branch: require a pull request, block direct pushes, dismiss stale approvals, and allow no bypass
(classic protection: turn on "Do not allow bypassing the above settings"; a ruleset: leave the bypass
list empty). Without that, an admin's push goes through. Agents and streams act with your own `gh`
login and git credentials (`STREAM_ENV` in `lib/stream.mjs` passes `HOME`, `GH_CONFIG_DIR` and
`SSH_AUTH_SOCK`), so the rule binds agents only when they push with a credential that has no admin rights.
`desk check` looks only at `review` repos, and only at `defaultBranch` and `main` (`lib/check.mjs`);
it warns when the server shows no protection, or when it cannot read it, and never fails on this. It
prints ok when the branch is protected or any ruleset applies; it does not check what the rule
requires (a pull request, no bypass).

The desk's own gates run on the developer's machine and can be skipped:

- `desk wt merge` checks that the branch is pushed, the recorded check did not fail, CI is green and
  the newest verdict that counts is `MERGE @<head sha>`, with no blocking verdict on that head. On a `direct` repo, one with no `origin` skips the pushed gate and one with no `gh` id skips the CI gate
  (a `review` repo refuses to merge without both), and a head with no check line passes (`mergeGates`, `lib/wt-merge.mjs`).
  It also refuses a fix, feature, refactor or perf branch whose newest `validation` line counts a claim not verified, or has none (`desk wt prove`).
  A branch of any kind whose line verifies nothing and has an inconclusive claim is refused too, unless a `measured @<sha>` validation line
  stamped with the agent `validator` covers the head. Only `desk wt prove <slug> --measured` posts that line, and the plugin stamps it
  with the calling agent. A line from any other agent, an unstamped one included, does not count, and neither does a `measured @` note.
- `desk wt finish`, `wt rebase` and `wt merge` refuse a commit whose author is a placeholder (`lib/author.mjs`). The kit's own
  CI (`.github/workflows/ci.yml`, not shipped) holds this check too, on the commits new to each push (`scripts/ci-author-gate.mjs`),
  so a PC whose kit predates it cannot skip it there: `wt merge` waits for green CI.
- The verdict stamp (the mod, `hooks/verdictstamp.mjs`) records which agent runs each `desk board post`
  and each `desk wt prove --measured`, and of the MERGE verdicts posted from Claude Code the gate counts only a reviewer's, a verifier's or
  the main session's; an unstamped one from outside Claude counts as the owner's. It is a name, not a
  signature: see [Known limits](#known-limits) for what it does not stop.
- The spawn tier guard (the mod, in a desk session; `hooks/spawnguard.mjs`) refuses an `agent-desk:<type>` spawn whose
  model or effort is below the lowest `desk settings` row for that type, and names the model and effort to pass.
  A call that names no model or effort takes the agent file's. A `lens-reviewer` or `pr-reviewer` spawn is held to the `reviewer`'s rows. It cannot tell which task a spawn is for, so an
  `implement-hard` task run at an `implement` rank passes; the merge gate's review tier and verifier floor still
  judge the verdict. It lets the spawn through when the session had no tier table, for an unknown model, and on any error.
- The review rebase guard (the mod, in a desk session; `scripts/review-guard.mjs`) refuses a `reviewer`, `lens-reviewer`,
  `validator` or `structure-reviewer` spawn, with or without the `agent-desk:` prefix, whose prompt names exactly one open
  worktree that is behind its base (the default branch, or the open parent it is stacked on), and says to run
  `desk wt rebase <slug>` first. It runs after the spawn tier guard. It does not fetch, so it compares against the base as
  last fetched. A worktree claimed from a teammate's PR always passes. It lets the spawn through when the prompt names no
  worktree or more than one, on a timeout and on any error.
- The merge guard (the mod, in a desk session; `scripts/merge-guard.mjs`) refuses, in a Bash, PowerShell or Monitor call, an agent's `git push`
  that pushes to or deletes a branch outside the repo's `branchPrefix`, a `git merge` into such a
  branch, and `gh pr merge` on any branch, `--admin` included, on a repo with `merge: "review"`. Here a guarded
  branch means any branch outside `branchPrefix`, whether or not the server protects it. It also refuses an agent's `git push` to `<prefix>stack`, a delete of it and a merge into it: only `desk wt merge --ready` pushes it, with a lease that takes any sha a `stack push` note on the board names. Deleting the branch on the server (`gh api -X DELETE repos/<owner>/<name>/git/refs/heads/<prefix>stack`, or the PR page's Delete branch) stays open as the way out of a branch the desk did not push. On a desk with
  no `review` repo (`direct` is the default) it refuses nothing. It **fails open** on broken hook input,
  and when git answers that a directory is not a repo. It **fails closed** when `desk.config.json` does not
  load: every push or merge is refused, the reason names the file and its error and says to fix the config,
  and commands with no push or merge still pass. It also fails closed when git times out or cannot start:
  on a desk with a `review` repo the push or merge is refused, and the reason says to retry. Git gets 5 s per call; `AGENT_DESK_GUARD_GIT_MS` (a positive whole number of
  milliseconds) changes that, and an invalid value keeps 5 s. Keep it under about 7000: the plugin's hook
  wrapper kills the guard at 15 s and then allows the command. When the guard fails that way, or exits 1 on an error of its
  own, or answers something that is not JSON, the command goes through and the session log gets
  `agent-desk: merge guard failed open: <error>` once per session. The edit, suite and review-wait guards fail open and log the same way. A line it cannot read is refused only when it names `push`
  or `merge` or has a backslash after `$'`, and only on a desk with a `review` repo; then it is
  refused whichever repo it targets. A line that a `${...}` makes unreadable is also read with each `${...}` ending at
  its first `}`, and refused when that reading pushes or merges into a protected branch. Any other line it cannot place in a repo (a `cd $X`) passes.
  Known bypasses include `bash -c`, `eval`, scripts, aliases, `gh api` calls (ref writes, rule edits),
  `desk wt prove` (it runs the `accept:` text of a todo note through a shell, unseen by the hooks),
  Copilot, and any session without the mod (no plugin, or function hooks off);
  [Merge policy](commands.md#merge-policy) lists more.
- Anyone with push rights can run `git push` outside the desk. Only the server stops that, and only
  when the rule allows no bypass and the pushing credential cannot edit the rule.

## Known limits

The admin login is accepted as a limit; the rest are open, not fixed.

- **Agents hold your login (accepted).** Agents and streams use your own `gh` login and git
  credentials. On a repo where that login is admin, branch protection does not bind them: `gh pr
  merge --admin`, a direct push, or a `gh api` edit of the rule gets past it. The remedy is a pushing
  credential with no admin rights. See [Merge control](#merge-control).

- **Merge authority.** A Bash or PowerShell call that runs `board post` reaches the shell as the model
  wrote it. The mod reads the call as a post by its command words (a word ending in `desk` or `desk.mjs`,
  then `board`, then `post`), so a todo note or a grep that only quotes the words is not one. After the
  call it reads the `board: posted <id>` lines the post printed and runs `board stamp` once, as the calling
  agent's type. Every board reader takes a line's agent from its first stamp, else from the line's own
  `agent` (`hooks/verdictstamp.mjs`, `hooks/register.ts`, `lib/board.mjs`). The mod refuses a command
  that runs `board stamp`, and a MERGE sent through Monitor or in the background, since those print
  nothing it can stamp. A command may name `board stamp` only as data: a plain argument of
  `git commit -m`, `git tag -m`, `desk todo`, `desk decide` or `desk board post`. The call may hold no
  variable or other expansion in any word of any part, no carriage return and no `--%`. It may run
  nothing else but `cd`, set no variable, and open no editor (`-e`, `--edit`, or a `git` option the shell expands), so no
  pipe, function or editor in it can run the data. The mod reads the words as bash and as PowerShell,
  and both readings must agree. It refuses the call when the words cannot be read (an unbalanced
  quote), and when it holds a `$(...)`, a subshell or a heredoc. A post it cannot stamp (no marker, a failed agent lookup, a failed stamp child)
  keeps the agent the CLI recorded, which for a MERGE does not count; a failed child also tells the
  model to post the MERGE again in its own foreground call. A command that holds a MERGE post the mod
  does not read as a `board post` (`bash -c "./desk ..."`) runs unstamped and gets a conditional note:
  if the call posted a MERGE, post it with desk as a plain command word in its own foreground call.
  `desk wt merge` counts a MERGE of any form (`spot-check`, `overrides:`, `carried from`)
  only from `reviewer`, `verifier` or `main` (the main session), or from an unstamped line (`unknown`)
  whose poster had no Claude session id (`from: owner`). `from: owner` is also written by a `wt rebase` carry of the owner's own unstamped `MERGE`, never through `board post`. A blocking verdict counts from anyone. The mod
  also refuses, before it runs, a MERGE post it recognizes from any other agent. This stops a lead or implementer
  posting its own MERGE by mistake. It does not stop:
  - the main session posting a MERGE with no review: it records and counts as `main`;
  - any agent whose type is named `reviewer` or `verifier`, whatever plugin or folder defines it;
  - a MERGE from a Copilot session or a plain terminal whose stdin is a terminal: it records `unknown` and
    counts as the owner's (`wt merge` only warns). `board post` takes it only when stdin is a terminal and the person types back a code it prints there within 60 s. A script or child whose stdin is a pipe is refused, and so is one given a console or pty nobody types in (a hidden `Start-Process`, `cmd /c start`, `script`): it waits at the code and writes nothing;
  - a script that reads the prompt and types the code back (a pty master, `expect`, SendKeys): the post passes. This is tracked as T-1121;
  - an agent that writes `board.jsonl` without `desk board post`, or that controls the environment and
    command text of its own post: the stamp is a text test plus environment variables, so an agent
    set on it can produce a line that counts as the owner's.

  Without the mod (no plugin, or function hooks off), a post from an interactive Claude Code session
  records `unstamped` and its MERGE does not count; inside a stream it records `stream`. Use `merge: "review"` plus server protection.
- **Rulings.** `desk decide` has no owner check (`lib/decide.mjs`). An agent can write a ruling, and
  sessions read rulings at start. Review `decisions.jsonl` in diffs. The user setting `decidePrompt` (off by
  default) adds a check in the Claude plugin. With it on, a person is asked before an agent's shell line records a
  ruling or runs `desk settings set|reset decidePrompt`, and before an Edit, Write or MultiEdit changes the user
  settings file. Where nobody can be asked (`desk stream`, a host that answers for itself) the call is refused with
  "a ruling needs the owner's approval". The setting is read from the user file only: a value in
  `desk.config.json` is ignored with a warning, and `set --team` is refused. With it off, any session can record a
  ruling. A line the guard cannot read as one desk call is asked about too, when it names desk and decide: an
  expansion in the call, two calls on one line, or text handed to another reader (`bash -c`, `cmd /c`,
  `pwsh -Command`, `node -e`, `eval`, `iex`, `source`, a shell fed by a pipe, `xargs`, `find -exec`). The setting is
  read with unknown `desk.config.json` keys ignored. Like the verdict stamp, it stops an agent following the wrong
  rule, not a hostile one. It does not stop:
  - a ruling made by a script file, an alias or a function, or a command built in an earlier call;
  - a shell that reads a pipe while given an operand (`echo 'desk decide T-5 x' | sh -s -- a`);
  - other interpreters and launchers: `python -c`, `perl -e`, `node` reading its code from a file or stdin,
    shells it does not name (`dash`, `ksh`, `fish`, `wsl`), `Start-Process`, `parallel`, `fd -x`, `git rebase --exec`;
  - `decide` spelled with ANSI-C escapes (`desk $'\x64ecide' T-5 x`): the cheap first test never sees the word;
  - a `desk.config.json` that does not load for another reason (bad JSON, a value it refuses): the settings read
    fails and the guard lets the call through;
  - a shell line that writes, moves or deletes the user file by other means (`node -e`, redirection, `cp`);
  - bad JSON written to the user file: the reader ignores the file and the setting falls back to `false`;
  - a session or stream started with another `AGENT_DESK_SETTINGS`, which reads another file;
  - a `PermissionRequest` hook the user configured, which can answer the plugin's ask;
  - `desk todo note T-n "ruled: ..."`, which stops an owner todo waiting with no `decisions.jsonl` record, and
    `desk todo done` on an owner todo, which closes it;
  - a direct append to `decisions.jsonl` (it writes a record but leaves the todo waiting);
  - `npx desk`, and a session with no plugin;
  - the pane's Decide press and your own terminal, where no hook runs.
- **The merge guard fails open on broken input.** Broken hook input lets the command through, and so does git saying a directory is not a repo. A guard that crashes or times out lets it through too, with one `guard failed open` line in the session log. A `desk.config.json` that does not load, or git that times out or does not start, refuses the push or merge instead. See [Merge control](#merge-control).
- **Secrets egress.** Todo titles, notes, why and options and board text are not scanned for secrets. Redaction (the mod) restores the real value for every tool except `Agent`,
  `SendMessage`, `SubagentHandback`, `AskUserQuestion`, `WebSearch`, `WebFetch` and the role MCP tools
  (`hooks/redact.ts`, list in `hooks/roletools.mjs`). So Write, Edit and Bash get real values. There is no secret scan
  of the diff before `wt finish` or `wt merge`; only the places named in the egress table are scanned.
- **Release integrity.** `release.mjs publish` ships an allowlist of paths and a SHA-256 checksum,
  but no signature or attestation.
- **Comms hardening** (add-on, development repo only). Open: no per-IP limit before authentication; a token is
  not bound to the service URL; a service deployed before the secret scan does not scan posts through the remote
  `/mcp` endpoint and `POST /posts` (the stdio server refuses them), and `desk sync` then keeps `comms_post` asking
  whatever `services.comms.writes` says, since such a service's `/health` reports no `scan`. `desk sync` writes the service URL from
  `services.comms.url` into `.mcp.json` and `.vscode/mcp.json` (`lib/sync.mjs`). Whoever can edit the config or
  those files, an agent included, can point a teammate's client at another server, which then signs the
  teammate in at the identity provider it advertises; the teammate sees that provider when signing in. Read the add-on's README in the development repo before exposing the server.
- **No enforceable org policy.** `desk` runs `git` and `gh` itself. Those calls are not Bash
  tool calls, so a managed-settings Bash deny does not apply to them.
- **PR review.** The `orchestrate` skill tells reviewers to treat the PR's `CLAUDE.md` and
  `AGENTS.md` as data and take instructions from the base branch. The teammate-PR reviewer of step 2 (`pr-reviewer`)
  has no shell, and board text is cleaned on read in every field. Still open: from step 3 on (install, the repo's
  own test run, the validator, the lenses) the PR's code runs with a shell.
- **Self-hosted runner isolation.** Runners share the machine, and the reach of its
  account, with the developer, and a branch's workflow runs on push. Run runners in a VM or
  container with no access to your home folder or credentials.
- **Update check.** `desk status` without `--cached` or `--watch` runs `git ls-remote` at most every six hours, or every five minutes while it fails; no setting turns it off. The Desk pane runs that `desk status` every minute in every interactive desk session, shown or not; the VS Code sidebar does so while visible.
