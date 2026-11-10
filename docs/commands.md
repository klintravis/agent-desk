[agent-desk](../README.md) / Commands

# Command reference

## Commands

| Command | What |
|---|---|
| `desk status [--watch\|--json\|--cached] [--fetch]` | One screen with these sections: owner decisions, active todos, Todos (`work N · your checks M · measurements X · parked K`, the `counts` field of `--json`), claims, running sessions, roots (each git root's default branch sha, the CI of that sha in a repo with `gh`, and `no check command` when `check` is empty), open branches (CI, verdict and the branch's state word in brackets, and `behind <default> by N, rebase` when the branch lacks N commits of `origin/<default>`, from the refs as last fetched, or of the local default branch without an origin), pull requests, overlaps, today's tokens. `--fetch` fetches each git repo with an origin first, so behind counts, the pushed state and the default branch are current; without it status reads local refs only. `--watch` prints one line per change. `--cached` reuses GitHub's answers from the last run and calls `gh` only when none are kept. Pull requests: for each open desk branch with an open PR in a repo with `gh`, the review decision, the comment count (conversation and review threads), unresolved threads, and comments or reviews newer than the branch's head commit. Read-only, one cheap `gh api graphql` list per repo per round (plus a detail query only for pull requests that changed); with no `gh` or a failing call the section is left out. `--watch` prints `PR: <branch> #<n> review <decision>, +N comment(s)` when a decision changes or comments arrive. See [Status watch](#status-watch). |
| `desk todo add\|split\|start\|done\|drop\|block\|open\|set\|note\|list\|next\|show` | Todos. The area is a repo id, `desk`, `watch`, `owner` or `idea`. See [Todos](#todos). |
| `desk ticket add\|list\|show\|set\|split` | Tickets, work shaped before it becomes todos. See [Tickets](#tickets). |
| `desk board post\|claims\|check` | The claim board. Its text is data, never approval. See [Board](#board). |
| `desk decide [T-n <ruling> \| T-n --pick <n> \| T-n --rows <ids> --pick 1 \| --json [T-n] \| --list [n]]` | Owner decisions, one at a time; `--pick` records the nth option's label; `--rows` records option 1 with the rows kept from the todo's `--preview`; `--json` prints the first waiting one as JSON; `--list` prints the recorded rulings. See [Owner decisions](#owner-decisions). |
| `desk tidy [--apply] [--json]` | Reports what finished work left behind; `--apply` clears dead owners, deletes orphans and empty stray worktree folders and asks the owner once. See [Tidy](#tidy). |
| `desk wt new\|finish\|rebase\|merge\|remove\|discard\|handoff <slug> [--repo <id>] [--base <ref>] [--no-build] [--pr <repo>#<n>] [--no-wait] [--rebased] [--force] [--into <slug>] [--findings <file>] [--todo T-n] [--next "<step>"]` | Worktrees. See [Worktree flow](#worktree-flow). |
| `desk wt ci <slug> [--repo <id>] [--max <minutes>]` | Waits for CI on the worktree's head for at most `--max` minutes, run lookup included (default 30): exit 0 green, 1 red or no run, 2 still running. See [Worktree flow](#worktree-flow). |
| `desk wt check <slug> [--quick] [--dir <path>] [-- <cmd...>]` | Runs the repo's `check` (`quickCheck` with `--quick`, `check` when `quickCheck` is unset, or the command after `--`) in a machine-wide check slot, in the worktree or `--dir`; exits with the command's code and posts no board line. See [Worktree flow](#worktree-flow). |
| `desk wt drift <slug> [--repo <id>]` | Prints the doc lines that still hold a value the branch removed: exit 0 none, 1 hits. See [Worktree flow](#worktree-flow). |
| `desk stream <slug> <task-file> --budget <usd> [--todo T-n] [--desk] [--repo <id>] [--max-turns <n>] [--dry-run]` | Starts a detached headless Claude session that claims, implements, reviews and merges (in a `merge: "review"` repo it stops at the verdict). See [Streams](#streams). |
| `desk tokens [hours] [--json] [--session <id8>\|self] [--by-worktree]`, `desk tokens --verdicts [--json]`, `desk overlap` | Token use from Claude transcripts and Copilot sessions; `--verdicts`: first-pass MERGE rate and fix rounds per kind and reviewer model from the whole board. Files changed by two open worktrees. See [Tokens and overlaps](#tokens-and-overlaps). |
| `desk lenses <slug> [--json]` | The stack lenses a worktree's diff and its todo's kind match, one `<lens>: <reason>` line each, then a `critical` line when a changed file matches the repo's `critical` globs (not a lens). See [What is in the kit](kit.md#what-is-in-the-kit). |
| `desk init [--repo <id>=<path> ...] [--worktrees <dir>] [--harness claude,copilot] [--profile developer\|research] [--with comms] [--comms-root <path> \| --comms-url <url>] [--no-install]` | Makes the current folder a desk. See [Quickstart](../README.md#quickstart). |
| `desk sync [<checkout>...]`, `desk workspace` | Write harness files; write the VS Code workspace and hide the kit's plumbing in the desk folder (see below). |
| `desk settings [--json]`, `desk settings set <key> <value> [--team]`, `desk settings reset <key> [--team]` | Resolved model and effort per task id, the cache keys, `leads` and `mergeWip`, each with its source layer, the config's `profile`, `addons` and role names (`unset`/`none` when absent; `null`/`[]` in `--json`), plus warnings. `--json` adds `keys`, one entry per settable key. Without a subcommand it writes nothing; `set` and `reset` write your settings file, or with `--team` `desk.config.json` (a cache key goes to the desk's `.claude/settings.json`). See [User settings](settings.md#user-settings). |
| `desk check` | Runs the kit's tests, `claude plugin test` and `claude plugin validate`, and parses the JSON configs (the desk's own `desk.config.json` is loaded as the other commands load it, so a value they refuse fails the check). On a `review` repo it also reads the server's branch protection through `gh api` and flags a changed `merge` setting (warnings only; a `direct` desk runs one or two local `git show` calls for that flag and no `gh`). Warns when `kitVersion` differs from the installed kit, and for each desk-file line that breaks its schema (`schemas/`). |
| `desk home [--scratch]` | Prints the desk folder; exits 1 outside a desk, or when `DESK_HOME` names a folder without `desk.config.json`. `--scratch` prints the desk's scratch folder instead (absolute), creating it. |
| `desk adapter test <tracker\|wiki\|comms> [flags] -- <command> [args...]` | Checks an MCP server against the [contract](mcp-contract.md). See [Adapter test](#adapter-test). |
| `desk --version` | The kit version. |

### Adapter test

`desk adapter test <role> [flags] -- <command> [args...]` starts `<command>` without a shell as a stdio MCP
server and runs the role's checks from the [contract](mcp-contract.md). It writes real data: the tracker
test creates items, the comms test posts a note, the wiki test with `--publish-space` writes pages.

- `--container <c>` (tracker, required), `--query <text>` (wiki, required).
- `--retries <n>` (default 5, at least 1), `--retry-delay <ms>` (default 2000, at least 0), `--timeout <ms>` (default 30000, at least 1).
- `--parent-kind <k> --child-kind <k>` (tracker, both or neither), `--publish-space <key>` (wiki only).
- Exit 0 prints `OK <role> conformance: <n> checks`; 1 prints one line per failure; 2 is a usage error (including no `--`).

### Worktree flow

`wt` and `stream` each take only their own flags: they exit 1 on an unknown flag or a value flag without
its value.

- **`wt new`**:
  - Branches `<branchPrefix><slug>` from `origin/<defaultBranch>` (`--base <ref>` starts from another
    ref; a repo with no `origin` starts from its local default branch).
  - Refuses first, before any fetch or claim, when `mergeWip` branches (default 3) already hold a `MERGE @` verdict and wait to merge. The error names them; run `desk wt merge --ready`, or pass `--force`.
  - Writes the settings and posts a claim.
  - Copies the repo's optional `copy` paths (relative; gitignored files such as `.claude-plugin/types`) from the main checkout, skipping any that is missing.
  - Runs `install`, then `build`. `--no-build` skips the build.
  - Slugs are desk-wide: a slug already open in another repo is refused.
  - `--pr <repo>#<n>` starts from a teammate's open PR onto the default branch instead (see below).
- **Reviewing a teammate's PR**: `desk wt new <slug> --pr <repo>#<n>` (the form the Teammate PRs line prints) only fetches
  `refs/pull/<n>/head` into a worktree on `<branchPrefix><slug>`: no upstream, no copy, install or build, no git hook, and no settings written in it (`desk sync` and the `.code-workspace` leave it out).
  `finish`, `rebase`, `merge` and `stream` refuse it; the desk never pushes it to `origin` or to their branch, so it never starts CI for it.
  Its Open branches row in `desk status` reads `review <repo>#<n>` with CI `-`, not `not pushed`.
  The orchestrate skill's Teammate PR section reads the diff with a read-only `reviewer` first. Only then do the install, build, tests and the check
  run, and they run the PR's code on this machine with your rights: your files, credentials, tokens and network. Review only PRs from people you trust.
  Findings stay local (the board verdict and a report in the scratch folder) and are posted to GitHub only through the `post-review` skill, as one COMMENT review under your account, after you confirm. Do not start a Claude
  session by hand inside that worktree: it would load the PR's own settings and hooks. A self-hosted runner such as `adesk` is not isolated
  from this machine, and GitHub's own `pull_request` workflow already runs collaborators' PRs on it; require approval for outside collaborators' workflow runs in the repo's Actions settings.
  End with `desk wt discard <slug>`; after a newer push, discard and run `wt new --pr` again.
- **`wt finish`**:
  - Refuses uncommitted changes, and refuses a worktree that is not on `<branchPrefix><slug>`.
  - Prints the diff guard's warnings, runs the repo's `prePush` command if set (in the worktree, just before the push; non-zero refuses it, `wt rebase` too; a repo with no `origin` skips it), then pushes. Only then does it run `check` (the repo's `finishCheck` picks it: `full` by default, `quick` runs `quickCheck`, `first-full` runs `check` until the slug has a passed check; a quick run's board lines end in ` (quick)`, a full run's in ` (full)`), concurrently with the CI wait on the pushed head, and posts a board line `check <sha7> running (full)` as it starts, then `passed (full)` or `failed (full)`. It exits 0 only when CI is green and the check passed; a failed check exits 1 (`check failed: ...`) with the head already pushed. A repo with no `origin` just runs the check. The check (and `prePush`) is stopped with its process tree after `DESK_CHECK_TIMEOUT` seconds, else the config `checkTimeout`, else 3600; its output goes to `<scratchDir>/<slug>-check.log` (`<scratchDir>/<slug>-prepush.log` for `prePush`), written as it arrives and overwritten per run; the path is printed at the start as `check log: <path>` (`prepush log: <path>`). A failed run's log is also copied to `<scratchDir>/<slug>-check-failed-<sha7>-<ms>.log` (`<scratchDir>/<slug>-prepush-failed-<sha7>-<ms>.log` for `prePush`), which no later run overwrites; the failure prints that path as `check log: <path>` above the output's last 15 lines. At most `checkSlots` (default 2) such checks run at once on the machine, across desks; another waits for a slot, prints `waiting for a check slot (held by <slug>, <n> min)` about once a minute while CI is still watched, and starts its time limit only once it holds the slot. A later `wt finish` or `wt rebase` of the same worktree stops the older one's check and takes over its slot; the older one exits 1 without posting a check result. A later finish never stops a `wt check`. Use `--rebased` (`--force-with-lease --force-if-includes`) after a rebase; a push git rejects as
    non-fast-forward says so. `--rebased` never overwrites remote commits the branch has not seen (a fresh worktree over an old
    remote branch of the same name): integrate them (`git rebase origin/<branch>`) or, only if nobody else pushed to it, delete that remote branch.
  - The diff guard reads the branch's diff against the merge base and prints one `guard: <file>: <what>` line per finding: an added
    `@ts-ignore`, `@ts-expect-error` or `eslint-disable` (not in prose files), an added empty `catch`, an added skipped test
    (`.skip(`, `xit(`, `xdescribe(`, `{ skip:`), a deleted test file, or a test file that removes more `assert`/`expect(` lines than it adds.
    It only warns: it never changes the exit code, and a failure inside it is ignored.
  - `--no-wait` pushes and prints the `gh run list` command instead of waiting.
  - Waits for every GitHub Actions run on the pushed head through `gh`. CI is green only when
    every run succeeded or was skipped. The repo's workflows must run on pushes to every branch
    (`on: push: branches: ['**']`), not just `main`: otherwise there is no run to wait for.
  - Waits up to 5 minutes for GitHub to register the first run; with none, finish fails with
    `no CI run found for <sha> after 5 minutes`. A failed `gh` call in that wait counts as no run yet; if the last call
    failed, the error names the `gh` error instead. A missing `gh` fails at once. The read of the result after the
    watch is tried 3 times, 3 seconds apart; if all fail, finish fails saying CI's result is unknown.
  - Gives up after 30 minutes for all runs together (a dead runner): CI is reported `running`, with
    the `gh run watch` command per open run, no board `ci` line is posted, and the exit code is 1.
- **`wt ci`**: `desk wt ci <slug> [--repo <id>] [--max <minutes>]` waits for CI on the pushed head for at most `--max` minutes, finding the runs included (default 30).
  Exit 0 is green, 1 red or no run, 2 still running. A board `ci` line is posted only for a final result. `wt finish` uses the
  same wait. A `lead` runs `wt finish --no-wait`, then `wt ci --max 2` while it exits 2 (at most 15 times), because the
  harness moves a foreground call to the background after about 3 minutes.
- **`wt drift`**: `desk wt drift <slug> [--repo <id>]` finds the values the branch took out and where the docs still
  hold them. It diffs the merge base with the default branch against `HEAD`; a token is a number of 2+ characters, a
  quoted string of 3+ characters (searched without its quotes), or the words around `never`, `always`, `only` or
  `skips` (one on each side), found in a removed line and in no added line outside `openspec/changes`, `CHANGELOG.md`
  and `changelog.d`. Removed lines of test files are skipped.
  It searches `openspec/specs`, `docs`, `agents`, `skills` and `README.md` at `HEAD`, case-sensitive, whole words
  only (`30` does not match `30s`), and prints
  `<file>:<line>: <text>` under each token, at most 5 per token and then `+N more`. It never searches
  `openspec/changes`, `CHANGELOG.md` or `changelog.d`. Exit 0 with no hit, 1 with hits (a thrown error also exits 1,
  but prints on stderr). Not a gate: `wt finish` and `wt merge` do not run it; the `lead` runs it before the reviewer.
- **`wt check <slug> [--quick] [--dir <path>] [-- <cmd...>]`**: runs a check in a machine-wide check slot, the same slots `wt finish` uses (`checkSlots`), in the worktree or in `--dir`. Plain `wt check` runs the repo's `check`; `--quick` runs `quickCheck`, or `check` when `quickCheck` is empty; `-- <cmd>` runs that command instead. A command with quotes or shell characters goes after `--` as one quoted argument. With no command to run it exits 1. It runs with uncommitted changes, exits with the command's own code, and posts no board line. The output goes to `<scratchDir>/<slug>-wt-check.log`, and the path is printed as `check log: <path>`; a failed run is also kept as `<scratchDir>/<slug>-check-failed-<sha7>-<ms>.log` and the failure prints that path. It waits for a slot like `wt finish` does. The time limit is the same (`DESK_CHECK_TIMEOUT`, else `checkTimeout`, else 3600 seconds) and starts once it holds the slot. Agents run the final check and full-suite proofs this way, so they share the slots.
- **`wt rebase`**: refuses what `wt finish` refuses, fetches, rebases on `origin/<defaultBranch>`, then runs the
  `wt finish --rebased` path (`--force-with-lease --force-if-includes` push, then the check during the CI wait). A conflict aborts the rebase and leaves the
  worktree at its old head (the message says to rebase by hand, then run `desk wt rebase <slug>`); a git lock it cannot take fails the same way, naming the lock and saying the rebase did not run. It runs `git range-diff` from the reviewed commit (the sha of the newest board verdict,
  else the head before the rebase, said so) to the new head and prints whether only context changed or which
  commits differ, plus the old and new head (when the reviewed commit is the head or an ancestor of it, it skips range-diff and says it is unchanged), and names the verdict word (`MERGE`, `FIXES NEEDED`) of the reviewed commit.
  It carries a verdict only after a clean rebase: when the push step did not fail, the check passed, CI is not red (green or still running), the newest verdict (re-read after it) is
  `MERGE` on the reviewed commit with no blocker on it, and the range-diff from the reviewed commit pairs every commit with `=` or with a `!` whose own `+`/`-` lines are byte-equal (only context changed), it posts
  `MERGE @<new head> carried from @<reviewed commit>, verdict of <from> (<reviewer>); clean rebase, every patch equal` (`context changed` in place of the last words when a patch was only re-contexted) and prints
  `Carried MERGE`. When that holds before the push (every patch `=`, none merely re-contexted, a `MERGE` it would carry, no `check ... failed` line on the old head, and the repo has `origin` and `gh`), it runs no local check: it posts `check <sha7> skipped: clean rebase of <old7>` and CI decides the new head. Any other rebase runs the check as above. The text names who gave the verdict but copies none of its words; a second rebase keeps the
  original reviewer. A commit range holding a merge commit carries nothing (range-diff skips merges). Anything else (a `!` that is not context-only, a `<` or `>`
  commit, another verdict, a failed check) posts nothing and prints `No verdict posted`: `wt merge` still needs
  `MERGE @<head>`. While CI of the new head runs or has no run after a clean rebase whose check `wt finish` skipped, `desk status` shows the kept `MERGE` as `MERGE carries on CI`, without the `old head` mark. `wt finish --rebased` never carries: only `wt rebase` does. It says "Already up to date" and pushes nothing only
  when the head did not move, origin's branch already equals it and the newest verdict names the head or is not `MERGE`; otherwise it pushes and checks (a `MERGE` on an older commit still gets its carry). The push uses
  `--force-with-lease --force-if-includes` (Git 2.30 or newer), so a commit pushed to the branch from elsewhere makes it fail.
- **`wt merge --ready`** (no slug) merges every worktree whose newest verdict is `MERGE @<sha>` (not `MERGE AFTER FIXES`), oldest verdict first: for each it runs
  `wt rebase`, then `wt merge`. It skips up front a `merge: "review"` repo and a slug another session claims, and skips a
  branch whose rebase or merge throws (a PR worktree, a conflict, red CI, a failed check). It prints `merged: ...; skipped: <slug> (<reason>), ...` and exits 1 if
  anything was skipped, else 0. A slug on either side of `--ready` fails.
- **`wt merge`** needs all of these:
  - the branch is pushed
  - CI is green
  - the newest `check` board line for that head is not `running` or `failed` (a later `passed` on the same head clears it; no line at all passes)
  - the newest board verdict for the slug is `MERGE @<sha>` and covers the branch head
  - the main checkout is on the default branch and clean

  It then pushes the head to `origin` (a failed push leaves the default branch no further than `origin`; re-run;
  a re-run closes the work once the sha is on `origin`), fast-forwards the default branch (ff-only) to it, closes the todos started with
  `--slug`, posts `merged` and removes the worktree. If git refuses to remove it (modified or untracked
  files, a lock) git's reason is shown, the worktree and the claim stay and it exits 1: fix that, then
  `desk wt remove <slug>`. If git unregistered the worktree but the folder stayed (a shell holds it on
  Windows) the merge retries deleting the folder for about 4 s (a process held for a moment is no problem) and then
  closes as a normal remove. If the folder is still held it prunes, deletes the branch when git allows, posts `release`,
  warns which folder is held (a shell or an orphaned test run whose working folder is inside it; once free, `desk tidy --apply`
  removes it if empty, else remove it by hand) and exits 0. Before it deletes `streams/<slug>.md`, every
  `## Must-fix @<sha>` block in it is appended to `<desk>/findings.jsonl` (gitignored, like `board.jsonl`) as `{ts, slug, todo, sha, text}`
  (`wt remove` and `wt discard` do the same; no file or no block writes nothing). The `retro` skill reads it.
  Last, in a desk that is its own git repository, it commits the changed state files (`todo.jsonl`,
  `decisions.jsonl`, and `board.jsonl` only if git tracks it) as `<slug> merged`, nothing else: other staged,
  modified or untracked files stay as they were. A failed commit warns and the merge still succeeds; a desk
  that is not a git repository is left alone. Closing a merged PR and `--into` do the same.
- **`wt merge <slug> --into <other-slug>`** merges the branch into another agent worktree's branch
  (same repo, target clean and on its branch), then closes the source. On a conflict it aborts and
  leaves both as they were. Allowed under both policies; `--findings` is refused with it.
- **`wt remove`** removes a worktree and its branch once the branch is in `origin/<defaultBranch>`
  (`merge` calls it), and posts `release`. Like `merge`, it fails (`cd out of <path> first`) when your
  current directory is inside the worktree. If git unregistered the worktree but the folder stayed, it
  retries and finishes the same way as `merge`: branch deleted, `release` posted, a warning if the folder is still held, exit 0.
- **`wt discard`** drops the worktree and its branch, uncommitted work included, posts `release`, and returns the slug's active todos to open (wt and owner cleared, notes kept), then commits the desk's state files as `<slug> discarded`, the same way as `merge`.
  It refuses a slug another session holds unless you pass `--force`, and, like `merge` and `remove`,
  runs only from outside the worktree. If only the folder stays (git no longer lists the worktree) it
  retries deleting it for about 4 s, then finishes, with a warning naming the folder if it is still held; if git still lists it, it fails and keeps branch and claim.
- **`wt handoff <slug> --next "<step>" [--todo T-n]`** ends a session's turn on a worktree it keeps open: it writes the
  slug's active todo's `state` from facts (`head <sha>, clean|uncommitted changes, pushed|not pushed, CI <result>, verdict
  <verdict>`, the verdict without its `by` part, since `todo.jsonl` is committed) and `next`, then posts `release`. On a `--pr` worktree the pushed word is
  `review <repo>#<n>` and CI is `-`.
  It refuses a slug another session holds; `--todo` names the todo when none is active on the slug.

### Merge policy

Per repo, `merge` in `desk.config.json` is `direct` (the default; everything above) or `review`.
Under `review`, agents never merge into a protected branch (every branch outside `branchPrefix`):

- `desk wt merge <slug> --findings <file>` keeps the pushed, CI and verdict gates, then opens or
  updates a pull request carrying the verdict (its sha only) and the findings file (refused if the
  file or a commit subject is shaped like a secret), and stops. It
  never fast-forwards or pushes the default branch. Re-running it without `--findings` only prints
  the PR state.
- A person merges on the server (squash and rebase work). Re-run `desk wt merge <slug>`: it asks
  `gh` for the PR state, then closes the worktree, branch, claim and todos. `desk status` and the
  Desk pane show `PR #n merged: desk wt merge <slug> to close` (just `PR #n merged` when that PR's head
  does not hold the branch's head: a new commit or a reused slug).
- `desk wt remove` on an unmerged `review` branch points to `desk wt merge`.

**Only the server rule is a guarantee.** Set a branch protection rule or ruleset on the default
branch and every release branch that requires a pull request and blocks direct pushes, and
dismisses stale approvals. Nothing below replaces it:

- **The merge guard** (Claude plugin; `scripts/merge-guard.mjs` is the same check as a standalone
  `PreToolUse` script) refuses an agent's `git push` or `git merge` to a protected
  branch, and `gh pr merge`, in Bash and PowerShell. It is a best-effort parse. A line it cannot
  read that names `push` or `merge`, or has a backslash after `$'`, is refused on any desk with a `review` repo; its other errors
  (git, a broken config) allow the command.
  Tag pushes (`refs/tags/*`, `--tags`) pass; a bare `git push origin v1.2` is refused. A
  `git checkout` or `git switch` earlier on a line counts for a later bare push or merge:
  `git checkout main && git push` is refused from an agent branch. A switch only adds a refusal.
- **The `desk.config.json` deny**: on a desk with a `review` repo, `desk sync` denies the file-edit
  tools on that file, and `desk check` warns when the setting changed against upstream. It stops
  only Claude's edit tools, in sessions using the synced `.claude/settings.local.json`.
- `desk check` warns when the server shows no protection on the default branch (or `main`), and when
  it cannot read it. It never fails on this.

Known not to be covered: Bash or PowerShell edits of `desk.config.json`, a `cd` that the guard
cannot follow (`popd`, `cd -`), `bash -c`, `cmd /c`, `eval`, `Invoke-Expression`, `powershell -c`, `pwsh -c`, scripts and aliases, `$VAR` and `$(...)` as
branch names, a branch switch by `git switch -`, `git checkout @{-1}`, `git checkout $X` or another command (`git rebase x main`, `gh pr checkout`, `git symbolic-ref`), bash `git {push,} origin main`, `a[ 0 ]=x git push`, `a[x y]=x git push`, `a["]"]=x git push`, `a[b[0]]=x git push`, `env GH_REPO=o/a GH_REPO+=b gh pr merge` (env sets `GH_REPO+`, read here as an append), `GH_REPO=o/a env GH_REPO+=b gh pr merge 1`, `echo ${x:-$(git push)}`, `echo ${x:-'}'}; git push #'` (a `${...}` ends at its first `}`, whatever the quotes), `` echo `echo '`; git push; echo `echo '` `` (a backtick body with an odd quote is read past its backtick), PowerShell `[string] $x = git push` (spaced type), `$a[$i + 1] = git push`, `$a[ 0 ] = git push`, `($a,$b) = git push`, `$o.($k) = git push`, `$o[($k)] = git push`, `[Console]::Title = git push`, `$a <# x #> = git push`, `<# x #> git push`, `return git push`, `$(git push)` inside `@"..."@`, `@{ x = git push }` and its family (a PowerShell hashtable value whose key is only a `$(...)`, sits in parentheses, or has no `$`: `@{ "$(a)" = git push origin main }`, `@{ "$()" = ... }`, `@{ ("$x") = ... }`, `@{ "x" = ... }`, `@{ $() = ... }`), `. git push` and PowerShell 7's ``"pu`u{73}h"``, a quote spanning two lines of a heredoc fed to a shell, `gh api` ref writes, local commits on the main checkout (their push is refused),
Copilot, and any session without the plugin or the synced settings. `git push` with no refspec under
`push.default=upstream` goes to the upstream while the guard judges the current branch: a worktree
made from `origin/<defaultBranch>` tracks it until its first `desk wt finish`, so there it reaches
the default branch (git's default `simple` refuses that push). Heredoc text with a line starting
`git push origin main` or `git checkout main` is refused by mistake, and so is a later bare push after
a lone `git checkout` word that is not a protected branch: a file (`git checkout package.json`, write
`git checkout -- package.json`), a tag, a commit or `--track origin/agent/y`. A switch counts even if
it fails or moved another repo, so `git checkout main; git checkout agent/x; git push` is refused too.
A broken `desk.config.json` turns the guard off; a byte order mark does not break it.
`desk check` on a `direct` desk runs one or two local `git show` calls for the setting change flag
and no `gh`.

### Todos

`todo.jsonl` is append-only: each line sets fields on one todo and a todo is all its lines merged in
order, so two sessions never overwrite each other. New ids are taken under a short lock file,
`todo.jsonl.lock` (in the `.gitignore` `desk init` writes), so parallel `todo add` runs never share an id. Area `watch` holds what still has to be verified
live; area `owner` holds the decisions only the owner makes; area `idea` holds quick thoughts that are
not work yet: `todo add "<thought>" --area idea`, then `todo set T-n --area <repo id>` to promote one or
`todo drop T-n` to let it go.

- `todo add "<title>" [--area <repo id>|desk|owner|watch|idea] [--size ...] [--prio N] [--why ".."] [--parent T-n] [--after T-n]
  [--option "<label>: <why>"]... [--preview <rows.json>] [--summary "<about 50 characters>"] [--change <spec change>] [--tasks 2.1-2.3] [--model sonnet/medium] [--kind fix|feature|refactor|perf|docs]`. With one repo `--area` defaults
  to it; with several, `--area` is required. `--prio` must be an integer (anything else exits 1 and
  writes nothing). `--` ends the flags, so a title that starts with `--` is `todo add -- "--foo"`.
  A flag with no value, or whose value starts with `--`, exits 1 and writes nothing (`--all` takes none).
  `--summary` (cut to 60 characters, also `todo set T-n --summary`) is what the Desk pane shows for an active todo:
  an id row (id and summary, the title when unset), then `state:` and `next:`, each cut to one row at the edge,
  with one label on the id row, `wt:<slug>` else the owner (the summary is cut first). `todo show` and `todo list` keep the full title.
- `todo split T-n "<child>" ["<child>" ...]`: children inherit the area, change and priority.
- `todo start T-n [--slug <worktree slug>]` marks it active and yours; it refuses a todo whose `--kind` is
  other than `docs` and that has no `accept: <claim> | <command> | <expected>` note (the `validate` skill); `todo done T-n`, `todo drop T-n`,
  `todo block T-n` and `todo open T-n` set the status (`--why` or `--note` adds a note; any other flag or a word after the id exits 1 and writes nothing, as does a flag on `todo note`). Starting a todo another session owns takes it over and prints the previous owner on stderr. `wt merge` closes the todos started for its slug (active, or blocked after they were started) and their open
  children without another slug; an open todo only tagged with the slug stays.
- `todo set T-n --<field> <value>` sets a field of the todo schema except `id`, `created` and `notes` (`title`, `summary`, `status`, `area`, `size`, `prio`, `parent`, `after`, `owner`, `slug`, `why`, `option`, `note`, `state`, `next`, `change`, `tasks`, `model`, `kind`; handoff uses `--state` and `--next`); a `set` with no field, or with an empty `--note`, exits 1. `todo add`, `set`, `start` and `split` exit 1 on a flag that is not one of those fields (no junk field is stored), and `set` and `start` on a word after the id. `todo add <title words>` and `todo note T-n <text words>` join all the words; an empty note exits 1. Text over its cap (title 160, summary 60, why 1000, anything else 300 characters) is cut with a warning on stderr; a note is never cut: one over 1000 characters (`todo note` or `set --note`) exits 1 and writes nothing, since an `accept:` claim would lose its expected result. `todo add`, `set`, `start` and `split` need `--status` to be `open`, `active`, `blocked`, `done` or `dropped`;
  `todo add`, `set` and `start` need `--parent` to be an existing todo that is not the todo itself or one of its descendants (`split` children
  always hang under the split todo). `--after T-n` (on `add`, `set`, `start`, `split`) names a blocker: it must exist and must not be the todo itself, close a loop of `after` links, or be (or wait on, through `after` links and children) the todo's parent, which would deadlock `todo next`; `set --parent` re-checks the todo's blockers and its children's; `--after ""` clears it. Every `todo` command refuses `--id`, `--created` and `--notes`. A refusal exits 1 and writes nothing.
- `todo list [--area x] [--all]` shows the open tree without ideas (`--area idea` shows them, `--all`
  adds ideas, done and dropped); `todo next [--area x]` picks the open todo with no open children (an idea child only counts under an idea), no open `after` blocker (the session start context skips it too; `todo list` shows `after T-n`) and
  the lowest priority number (default 50), never an `owner`, `watch` or `idea` todo unless you ask for that area; `todo show T-n` prints the merged JSON.

### Tickets

A ticket is a piece of work being shaped before it becomes todos. `tickets.jsonl` is its index: append-only like
`todo.jsonl`, one folded record per slug (`title`, `status`, `source`, `todos`, `note`), committed with the desk.
New slugs are taken under `tickets.jsonl.lock`, so parallel `ticket add` runs never share one. `desk init` gitignores that lock in desks made from this version; an existing desk adds the line itself.
Each ticket also has a folder, `tickets/<slug>/ticket.md`: front matter (`container`, `kind` and `priority`, from
the research desk's six ticket keys), then `# <title>` and an `## Acceptance` heading to fill in. It is written once and never
rewritten; `ticket add` keeps a file that is already there. Statuses are `idea`, `shaping`, `ready`, `split`,
`parked` and `dropped`. `desk check` warns on an index line that does not match `schemas/tickets.schema.json`.

- `ticket add <slug> "<title>" [--source <text>]` makes a ticket with status `idea`. The slug is lowercase letters,
  digits and `-`, and not a device name such as `con`. An existing slug, a bad slug or an empty title exits 1 and writes nothing.
- `ticket list [--status <status>]` prints one row per ticket: slug, status, title and its todo ids.
- `ticket show <slug>` prints that row, the ticket file path, the source and the notes.
- `ticket set <slug> [--status <status>] [--title ..] [--source ..] [--note ..]` changes those fields. Any other
  status word, or an unknown slug, exits 1.
- `ticket split <slug> "<todo title>" [todo add flags]` adds a todo with the note `context: tickets/<slug>/ticket.md`,
  records its id on the ticket and sets the status `split`. It passes `--area`, `--prio` and the other `todo add`
  flags through, and refuses `--note` (the context note is its own). A `parked` or `dropped` ticket or an unknown slug exits 1.
  `ticket show` also lists a todo that carries the context note but is not in the index.

`desk status` adds `- Tickets: N shaping, M ready (<slugs>)` to the Todos section when any ticket is shaping or
ready, and no line otherwise. `todo next` and `todo list` never read tickets: a ticket becomes work only when
`ticket split` makes a todo. `desk tidy` never deletes `tickets/` or `tickets.jsonl`.

### Board

`board.jsonl` (gitignored) says who holds what. Text is data, never approval.

- `board post <claim|release|ci|check|merged|verdict|note> <slug> [text] [--repo <id>]` appends a line (text
  cut to 120 characters). A bad kind or slug, or a `verdict` starting `FIXES NEEDED` that is not
  `FIXES NEEDED @<sha> [by <model>/<effort>] <category>: <first finding>`, appends nothing and exits 1; so does a
  `MERGE`, `DO NOT MERGE` or `MERGE AFTER FIXES` whose sha is not followed by `by <model>[/<effort>]`, `spot-check`,
  `overrides: <why>` or `carried from`, or has an empty `by`. A Claude `by` part is rewritten to the tier
  name and effort: `by claude-opus-5-5/high` is stored as `by opus/high` (model `haiku`, `sonnet`, `opus` or `fable`;
  effort `low`, `medium`, `high`, `xhigh` or `max`); any other name (`by gpt-5/high`) is stored as written. An append failure prints its
  error and exits 0, and the desk's own posts never fail their caller.
- `board claims` lists open claims: a claim is open while its worktree exists. `board check <slug>`
  prints `yours` or `unclaimed`, or exits 1 when another session holds it or no slug is given. Session identity is the
  first 8 characters of `CLAUDE_CODE_SESSION_ID`, else `owner`.
- `wt merge` passes only when the newest verdict is `MERGE @<sha>` (7 to 40 hex characters) that is a
  prefix of the head, and no `FIXES NEEDED`, `DO NOT MERGE` or `MERGE AFTER FIXES` verdict names that head after its
  last `MERGE @<sha> overrides: <why>` (a `DO NOT MERGE` on the head is never overridden: only a new commit clears it).
  The session-start context embeds the open claims, the files in `streams/` and the last 8 lines.
- A review verdict reads `<VERDICT> @<sha> by <model>/<effort>`, from what the agent's brief states (`by <model>`
  alone if the brief gives no effort). The merge gate ignores the suffix. The record reaches only people who can read
  that desk's board: `board.jsonl` is not in git, and a todo's `--state` quotes verdicts without the `by` part.

### Owner decisions

A ruled decision (its todo holds the `ruled:` note `desk decide` writes) stops waiting while it is active: it is
listed with the work todos, and `desk decide T-n` refuses it. Set back to open (`desk todo set T-n --status open`) or blocked it
waits again, and a new `desk decide T-n` replaces the old ruling.

Write a decision with options, the recommendation first:

```
desk todo add "Refuse an unparseable push?" --area owner --why "The guard cannot read every line." \
  --option "Refuse: a hidden push cannot slip through, at the cost of rare false refusals" \
  --option "Allow as before: no false refusals, but a hidden push can pass"
```

`--option "<label>: <why>"` is repeatable and splits at the first `: `. Give 2 to 4, with labels of at most 60
characters (the dialogs take 2-4 short labels); anything else is refused. `--why` is then the context of the
question. A todo with only `--why` still displays: its text is split on `;` into options, and `Label: rationale`
parts are read as label and why only when every part has a short, distinct label other than `Recommended`, `other` or `or`.

`desk decide` prints the first waiting `owner` todo: its title, its context, the recommendation and the other
options, numbered from 1, each with its why under it. `desk decide --json` prints the same decision as
`{id, title, context, options: [{label, why}]}`, or `null` when none waits; `desk decide --json T-n` prints
that decision, or `null` when T-n is not waiting (the flag goes first: `desk decide T-n --json` records the ruling `--json`). `desk decide T-n '<ruling>'` appends
`{date, todo, title, text}` to `decisions.jsonl`, then closes the todo: choosing an option records its label, and
your own words are allowed too. `desk decide T-n --pick <n>` records the nth option's label, counted from 1 as `--json`
lists them, so the label never crosses a shell; `--pick` counts only as its own argument, so one argument reading
`--pick 3` is plain text, while one argument starting `--pick=` (`--pick=2`) is refused, recording nothing. A position that is not a whole number or out of range, or a todo with no options, exits 1 and
closes nothing. A ruling shaped like a secret, an opening private key marker alone included, also exits 1, recording nothing and closing nothing,
since `decisions.jsonl` is committed. `desk decide --list [n]` prints the last `n` rulings (default 20), oldest first.

**A preview.** `todo add|set --preview <file>` gives an owner todo (one with `--option`s; without any it is refused) rows to select from: the file holds a JSON array of
1 to 500 rows `{id, kind, title, parent?, labels?}`, with unique ids of 1 to 40 characters holding no comma or
whitespace, `kind` up to 40 characters, `title` up to 160, `parent` shaped like an id, and up to 10 labels of up to 40.
The file is refused whole, never cut, exiting 1 and writing nothing, for a bad shape, a value over a cap, an unreadable
file, or any string shaped like a secret (the todo file is committed); the message names the row and field, not the
value. `decide --json` and `status --json` carry the decision's `preview`, and the printed decision names the row count.

`desk decide T-n --rows <id,id,...> --pick 1` (or `--rows <ids> <option 1's label>`) records option 1 with the rows
kept. `--rows` comes first after the id. The ruling text, the `ruled:` note and the `text` in `decisions.jsonl` stay the
option's label; the ids go to a `rows` array on the record (deduped, in preview order) and to a `rows: a,c` note
after the `ruled:` note. `decide` is the one gate and records nothing on a refusal (exit 1): `--rows` on a todo with no
preview, with no ids, with an id that is not a row, or with any ruling but option 1's label; and option 1 without
`--rows` on a todo with a preview. Any other option, or your own words, is recorded as before, without `rows`: that is
how a preview decision is declined.

### Tidy

`desk tidy` reports what finished work left behind and writes nothing. `desk tidy --apply` acts on the report, and the
`handoff` skill runs it; `kickoff` reads the report. `--json` prints the report as one object. Tidy never closes a todo
and never writes `board.jsonl`.

- **Dead owners.** An open todo's `owner` is cleared when that session's newest transcript in a desk project folder
  (subagents included) is over 24 hours old and the session holds no open claim. Only `owner` changes, plus a note: the
  status, `state` and `next` stay. A missing transcript means unknown: it is listed and never cleared. The todo is read
  again just before the clear, and one whose owner changed or that closed since the report is skipped.
- **Orphan files.** Only `streams/<slug>.md` and `<slug>-prompt.txt`, `<slug>-run.jsonl` and `<slug>-run.jsonl.err` in
  `scratchDir`, directly in those folders, never a link. Deleted for good, and only with all of: no worktree for the
  slug, no open todo for it, at least 24 hours old, and a board line (`<slug>` or `desk-<slug>`) or closed todo naming it. A failed stream's log
  therefore survives while its todo is open. With no worktrees folder, every file is kept and listed.
- **Stray worktree folders.** A folder in the worktrees folder whose name is a repo's worktree prefix plus a valid slug,
  and that `git worktree list` does not name, is listed (`strayFolders` in `--json`). `--apply` removes one that is
  empty (a plain `rmdir`, so a folder that gained an entry is refused) and never one that holds anything, a link
  included. A removed folder is `deleted` under `applied`; one still held by a process is `failed` with the error
  code, and the run goes on. If the listing fails for a repo, that repo's folders are listed as kept, not stray. A
  worktrees folder that is itself a link is scanned and its empty strays are removed there; no other link is followed.
- **Worktrees outside the worktrees folder.** A worktree that a repo's `git worktree list` registers somewhere other
  than directly in the worktrees folder (a scratch folder, say; not the main checkout, not a bare entry) is listed
  (`outsideWorktrees` in `--json`, each with `dir` and `repo`). Tidy never removes, prunes or writes into one.
- **Silent claims.** An open claim is listed (`silentClaims` in `--json`: `slug`, `from`, `hours`, `release`) when the
  newest of the claiming session's last board line and its newest transcript (subagents included) is 24 hours or more
  ago and the worktree's `HEAD` has no commit made after the claim. Each row carries the hint
  `desk board post release <slug> "silent"`. Tidy never releases a claim, even with `--apply`. If git cannot read the
  worktree's head, the claim is not listed.
- **The owner question.** Tidy lists todos that look finished (merged slug with no worktree, or a parent whose children
  are all closed), stale (not area `owner` or `idea`, not updated for 14 days, with no open child or claim) or forgotten (area `watch`, 14 days, or a title ending in `(T-n)` where T-n has been `done` for 14 days). It
  raises them as one `owner` todo with `source` and `tidyIds` for `desk decide`; while that todo is open it raises no
  other. An id an earlier question named is not raised again, so keeping a todo sticks; `desk tidy` still lists it.

The 24 hours and 14 days are constants in `lib/tidy.mjs`, not config.

### Tokens and overlaps

`desk tokens --verdicts [--json]` reports review quality from the whole board history (the hours argument is ignored,
no transcript is read). A cycle is a slug's verdicts up to its next `merged` line, so a reused slug has several, all
counted under one kind. Per kind and per reviewer it prints branches, first-pass (the first reviewed verdict is a clean
MERGE) and fix rounds (distinct blocking heads). Only verdicts carrying `by <model>[/<effort>]` name a reviewer; a cycle
with none is `skipped`, a cycle not yet merged is `open`, and a discarded or removed slug drops its open verdicts.

`desk tokens [hours] [--json] [--session <id8>|self] [--by-worktree]` reads the Claude transcripts of sessions run in
the desk, its repos and its worktrees, for the last `hours` (default 24). It also reads GitHub Copilot agent session records under `~/.copilot/session-state/<uuid>/` and VS Code chat sessions under `workspaceStorage/<hash>/chatSessions/` in its user dir (one main row each; a session whose last event is `session.shutdown` is not running). Per session and subagent: calls,
peak context (the fullest prompt), fresh input (input plus cache writes), output, cache percent
(cache read over all input), time, depth (0 a main session, 1 its subagent, 2 a subagent's subagent) and parent (`main`, or the
spawning agent's id, matching `agent-<id>.jsonl` in `file` of `--json`). Two lines before the total cover the subagents: runs and nested runs, the first call's share of fresh
tokens, cache reads per call, and warm starts (a first call that reads 5k or more from cache) as `warm/runs` by the gap
since the last spawn of that agent type and model, in the listed rows. A `cache-cost:` line gives the input cost against plain input (cache reads 0.1, 5m writes 1.25, 1h writes 2; ratios, the kit keeps no price table), overall and per session with its subagents. A `warm-hold:` line counts main-session calls that came 1h to 5h after the previous one on a context over 20k: held warm (it read at least half the previous context from cache; saved = reads x 1.9) or rewritten cold; a partial read counts as neither. Pings never reach the transcript, so their cost is not counted and any other fork of the main context that read most of it also counts as held. With `--by-worktree` neither line prints, and a session with no input shows `-`. `--session self` limits it to the current session
(`CLAUDE_CODE_SESSION_ID`). `--by-worktree` prints one row per worktree instead (calls, fresh, output, cache
percent; largest fresh first), so what one change cost needs no adding up. `--json` rows always carry `running` (the last entry is under 10 minutes before the run, the window status uses; not the agent's state, which is `finished`), `costX` (the `cache-cost:` multiplier, null with no input), `w5` and `w1h` (cache writes by lifetime), `held`, `cold` and `heldRead` (the warm-hold counts), `worktree`, `depth`, `parent`, `firstFresh` and `firstRead`; a main session's row also has `title`, a subagent's `type` and `about`, and a subagent row with calls `sinceSpawn` (seconds since that last spawn, null on the first). A subagent row also has `id` (the agent id), `finished` (true once its meta says so) and `effort` (`''` when unknown); a main session's row has `subagentsDir`, the folder of its subagents (set even when it does not exist).

A transcript's worktree is the slug (`<repo>:<slug>` with several repos) from `desk.config.json` alone, so removed
worktrees count: a main session takes the worktree of its first working folder, else the one its first message names;
a subagent takes the one its brief names, else its parent's. Everything else is `(desk)`. Limits: the window is the
transcript's modified time and a transcript in it counts whole, so a long change needs a large `hours`; transcripts
Claude Code has deleted are gone; a subagent brief that gives only a slug falls back to its parent's worktree.
The brief is read in memory and never printed. `desk overlap` prints one `a + b: file, file` line for each pair of open
worktrees of one repo that changed the same file (committed against the default branch, plus uncommitted).

### Status watch

`desk status` is one screen with these sections: Owner decisions waiting, Active todos, Todos (open todos by kind: work, your checks = area `watch` with a `step:` note, measurements = area `watch` without one, parked = blocked or area `idea`; area `owner` left out; plus a `Tickets:` line when a ticket is shaping or ready), Claims,
Running sessions (transcripts written in the last 10 minutes, each by its title with its id, worktree and agents), Roots (each git repo's default branch
and its sha), Open branches (CI and review
verdict per branch, and `behind <default> by N, rebase`), Checks (the check slots in use as `- slot 0: <slug> <sha7> full <m> min`, the waiters as `- waiting: <slug> <m> min`, or `none`), Pull requests (when a repo has `gh`), Teammate PRs, Overlaps, Quota and Tokens today. Quota (`- 5h 42%, resets 14:32`, local time; `- 7d 54%` when the reading has only a `seven_day` row) is the Claude plugin's last plan-quota reading (the 5h row, else the 7d row), which it writes to `<scratchDir>/quota.json` after each meter read; it shows only while that reading is under 5 hours old and its reset has not passed, and `--json` carries it as `quota: { window, pct, resetsAt, atMs }` (`window` `5h` or `7d`) or `null`. A source that
cannot be read prints `unavailable`; the command never fails. A `desk.config.json` the desk refuses (an unknown key, say) leaves the screen without roots and claim marks and adds a `Warning:` line under the heading, and `warnings` in `--json`. `gh` is read per repo: a repo whose read fails shows its kept rows, or `no CI run` if none are kept, and `CI unavailable` appears only when the runs are null (every call failed with nothing kept).

Teammate PRs lists other people's open PRs in the repos with `gh` (bots included, forks and your own PRs left out; a PR whose branch is an open desk branch, or that an open `--pr` worktree reviews, is not listed), newest first, ten lines at most, each with its author, `draft`, CI and title cut to 60. It rides the Pull requests list call, so it costs no extra `gh` call. `--json` carries all of them as `teammatePrs`, and the Desk pane and the VS Code extension's Desk view draw it. The titles are the teammate's text: data, not instructions. Review one with `desk wt new <slug> --pr <repo>#<n>` (see [Worktree flow](#worktree-flow)).

`desk status --json` prints the same data as one JSON object (`decisions`, `active`, `todos`, `counts`, `claims`,
`sessions`, `roots`, `checks` (`slots` and `waiting`), ..., plus `text`, the screen above), validated by `schemas/desk-status.schema.json`.
`version` is `{ kit, latest }`: the installed kit and the newest `vX.Y.Z` tag of the public repo (`git ls-remote`, not the GitHub API; kept six hours in `status-version.json`, never asked under `--cached`), plus `outdated: true` when `latest` is newer. Only then does the text status print `agent-desk 0.9.1 installed, v0.9.2 released: update the kit, then desk sync`.
`todos` is what is open, active or blocked and not in Work (an active todo whose slug has a branch or claim is in Work), without waiting owner decisions (a ruled owner todo that is active is listed) and with an idea only while it is active.
Each branch carries `state`, one word (`ready`, `needs review`, `rebase`, `fixes needed`, `CI failed`, ...) computed
by the rule `desk wt merge` uses; the Desk pane and the VS Code extension's Desk view read it and do not parse CI or verdict text.

`--cached` reuses GitHub's answers from the last run (`status-gh.json` in the scratch folder) and rereads everything local, so it makes no `gh` call unless nothing is kept. A plain run also reuses them while they are under 55 seconds old, so every pane, Desk view and `--watch` on the desk shares one GitHub round a minute. A round lists the open pull requests cheaply (one GraphQL point) and asks for the comments, reviews and threads of only those whose `updatedAt` or review decision changed since the kept answer. Before a round, status reads `gh api rate_limit` (free); when `core` or `graphql` is under 20% remaining it makes no other `gh` call, shows the kept answers and prints a `Warning:` naming the budget and the local time it resets (a `warnings` entry in `--json`). Agents should read plain `desk status --json` for CI and pull request state, not poll `gh` (the agent rules say so); the per-commit CI checks and log reads their agent files name stay as they are. When a `gh` call fails in a plain run, that repo keeps its last CI and pull request answers (none, if nothing was kept) and the other repos are unaffected; a repo whose call succeeds replaces them, even with none. The Pull requests section is left out when no repo has `gh` or every call failed with nothing kept; CI reads `unavailable` when every call failed with nothing kept; a repo with an empty `gh` shows `CI -`. The Desk pane and the VS Code extension's Desk view use it when a local file changes, and run without it at start and every minute (the Desk view only while it or its editor tab is visible). When a run fails or times out after one succeeded, both keep drawing the last status under a small dim `stale` marker (in the Desk view the error is its tooltip) until a run succeeds; with nothing drawn yet they show the error.

`desk status --watch` (run it under a monitor) checks every 90 seconds and prints one line per change:
`BOARD: <json>` for a new board line, `CI: <branch> <sha> completed <conclusion>`,
`AGENT+: <session> <agent> (<model>)` for a new running agent, `CTX>250k: ...` when one passes 250k
tokens of context (printed once ever per agent run, like `OWNER+:`), `OVERLAP: <pair>` (also posted as a board note), `OWNER+: T-n <title>` for a new owner
decision (printed once ever), `RED: <repo> <sha>` for a red default branch (once per sha, also posted as a board note) and `PR: ...`. A failed look keeps the last good one.

### Streams

`desk stream <slug> <task-file> --budget <usd>` writes the prompt and the log to `scratchDir`
(`<slug>-prompt.txt`, `<slug>-run.jsonl`, `<slug>-run.jsonl.err`) and starts a detached headless
`claude -p` in the desk folder that claims, implements, reviews and merges (in a `merge: "review"` repo it stops at the verdict).

- `--budget <usd>`, or `budgetUsd: 5` in a front matter block at the top of the task file, is
  required and passes `--max-budget-usd`; the flag wins. Without either the command fails with
  `a stream needs a budget` and writes nothing, `--dry-run` included.
- `--todo T-n` tells the run to start and split that todo; `--repo <id>` picks the repo.
- `--desk` is desk work: edit the desk folder directly, no worktree pipeline.
- `--max-turns <n>` (default 80).
- `--dry-run` prints the claude command line, then `env: <names>` (the variables the child would get,
  sorted, no values), then the prompt, and starts nothing.
- Permissions: the run gets `--permission-mode dontAsk` (a tool call no allow rule covers is denied,
  and no settings file can switch the run to a bypass or auto mode), `--allowedTools` with the desk's
  `streamTools` (else the kit default) plus `Bash(./desk *)` and `Bash(<desk folder>/desk *)`, and
  `--tools` with those rules' tool names, so a tool not named there does not exist in the run. See
  [the config](config.md). `streamTools: []` makes the command fail before anything is written.
- What this does not stop: allow rules in the desk's `.claude/settings.json`, its `settings.local.json`
  and the user's `~/.claude/settings.json` still add to `--allowedTools`. A bare `Bash` there lets the
  stream run any command, whatever `streamTools` says. MCP servers the desk loads are not cut by
  `--tools`, and `Bash(node *)` or `Bash(npm *)` run any code. On a desk whose settings allow only
  patterns, the stream's rules are its boundary.
- The child's environment is an allowlist (see [the stream child's environment](settings.md#the-stream-childs-environment)):
  it does not get `GH_TOKEN`, `GITHUB_TOKEN`, `DESK_TEAM_TOKEN` or any variable the list does not name,
  nor the calling session's variables (`CLAUDECODE`, `CLAUDE_CODE_SESSION_ID`, `CLAUDE_CODE_ENTRYPOINT`,
  `CLAUDE_CODE_SSE_PORT`, `CLAUDE_CODE_MESSAGING_SOCKET`, `CLAUDE_CODE_MESSAGING_TOKEN`, `CLAUDE_PID` and
  the rest), so the board credits its claims to it and it cannot attach to the caller's socket or messaging
  pipe. `AWS_` and `GOOGLE_` variables pass only when the caller runs claude on Bedrock or Vertex.
  `DESK_HOME` is set for it.
- On Windows with only a `claude.cmd` shim (no `claude.exe`), claude runs through `cmd.exe` with each
  argument quoted; a `streamTools` rule or desk path holding `"` or `%` fails the command before claude starts.
- In a `merge: "review"` repo the run's final message (the last `result` line of `<slug>-run.jsonl`) holds the `PR findings:` block of the last reviewer or verifier report (the verifier's after a fix round); save it for `desk wt merge <slug> --findings <file>`.
