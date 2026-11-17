[agent-desk](../README.md) / Commands

# Command reference

## Commands

| Command | What |
|---|---|
| `desk status [--watch\|--json\|--cached] [--fetch]` | One screen with these sections: owner decisions, active todos, Todos (`work N · your checks M · measurements X · parked K`, the `counts` field of `--json`), claims (first line `Leads: <used> of <cap>`), running sessions, which also holds the idle and waiting rows (listed first: `waiting <age>: permission prompt` or `waiting <age>: finished, no input` for a session stamped by the Notification hook, then `idle <age>: holds a claim, no activity (waiting on the owner, or stopped)` for a claim holder whose main row and agents are quiet, then the rest; stamps in `<scratchDir>/waiting/` older than 24 h are pruned), roots (each git root's default branch sha, the CI of that sha in a repo with `gh`, and `no check command` when `check` is empty, and `held: red whole run <sha7> (T-n)` when a whole run on the default branch failed with no pass after it), open branches (CI, verdict and the branch's state word in brackets, and `behind <default> by N, rebase` when the branch lacks N commits of `origin/<default>`, from the refs as last fetched, or of the local default branch without an origin), pull requests, overlaps, today's tokens. `--fetch` fetches each git repo with an origin first, so behind counts, the pushed state and the default branch are current; a fetch that fails or takes over 60 s is named on stderr (`fetch failed: <repo> (...)`) and status goes on from the local refs; without it status reads local refs only. `--watch` prints one line per change, including `IDLE: <session> <slug>` and `WAITING: <session> <type>`. `--cached` reuses GitHub's answers from the last run and calls `gh` only when none are kept. Pull requests: for each open desk branch with an open PR in a repo with `gh`, the review decision, the comment count (conversation and review threads), unresolved threads, and comments or reviews newer than the branch's head commit. Read-only, one cheap `gh api graphql` list per repo per round (plus a detail query only for pull requests that changed); with no `gh` or a failing call the section is left out. `--watch` prints `PR: <branch> #<n> review <decision>, +N comment(s)` when a decision changes or comments arrive. See [Status watch](#status-watch). |
| `desk todo add\|split\|start\|done\|drop\|block\|open\|set\|note\|list\|next\|show` | Todos. The area is a repo id, `desk`, `watch`, `owner` or `idea`. See [Todos](#todos). |
| `desk ticket add\|list\|show\|set\|split` | Tickets, work shaped before it becomes todos. See [Tickets](#tickets). |
| `desk board post\|claims\|check\|floor` | The claim board. Its text is data, never approval. See [Board](#board). |
| `desk decide [T-n <ruling> \| T-n --pick <n> \| T-n --rows <ids> --pick 1 \| --json [T-n] \| --list [n]]` | Owner decisions, one at a time; `--pick` records the nth option's label; `--rows` records option 1 with the rows kept from the todo's `--preview`; `--json` prints the first waiting one as JSON; `--list` prints the recorded rulings. See [Owner decisions](#owner-decisions). |
| `desk tidy [--apply] [--json]` | Reports what finished work left behind; `--apply` clears dead owners, deletes orphans and empty stray worktree folders, drops token filter saving rows older than 30 days and asks the owner once. See [Tidy](#tidy). |
| `desk wt new\|finish\|rebase\|merge\|remove\|discard\|handoff <slug> [--repo <id>] [--base <ref>] [--no-build] [--pr <repo>#<n>] [--no-wait] [--rebased] [--force] [--into <slug>] [--findings <file\|dir>] [--todo T-n] [--next "<step>"]` | Worktrees. See [Worktree flow](#worktree-flow). |
| `desk wt ci <slug> [--repo <id>] [--max <minutes>]` | Waits for CI on the worktree's head for at most `--max` minutes, run lookup included (default 30): exit 0 green, 1 red or no run, 2 still running. See [Worktree flow](#worktree-flow). |
| `desk wt check <slug> [--quick\|--whole] [--dir <path>] [-- <cmd...>]` | Runs the repo's `check` (`quickCheck` with `--quick`, `check` when `quickCheck` is unset, or the command after `--`) in a machine-wide check slot, in the worktree or `--dir`; exits with the command's code; the plain form on a clean tree reuses a recorded `passed (whole)` line for HEAD instead of running. `--whole` runs `check` with `DESK_CHECK_WHOLE=1`, so a selecting check runs every suite and a pass on a clean tree posts `passed (whole)` for HEAD; like `wt whole`, it runs alone in the quiet box. See [Worktree flow](#worktree-flow). |
| `desk wt whole [--repo <id>]` | Runs the repo's `check` as a whole run on the default branch's head, in its own detached worktree; reuses a recorded `passed (whole)` line for that head, else posts `passed (whole)` or `failed (whole)` under the slug `whole`; a failed run files one `Red whole <repo> <sha7>: ...` fix todo. The run takes the quiet box: it waits for the checks already running, then runs alone, while other checks wait and `wt new` and `desk stream` are refused. See [Worktree flow](#worktree-flow). |
| `desk wt drift <slug> [--repo <id>]` | Prints the doc lines that still hold a value the branch removed: exit 0 none, 1 hits. See [Worktree flow](#worktree-flow). |
| `desk wt prove <slug> [--repo <id>] [--fresh] [--measured "<claim>: <base> -> <head>"]` | Runs the todos' `accept:` notes on detached head and base copies and posts a `validation <n>/<m>/<k> @<sha7>` board line: exit 0 when every claim is verified, 1 otherwise. A proof that counts for the head, with the same claims, is printed again with a `reused:` line and nothing runs; `--fresh` always runs. With `--measured` it runs nothing and posts the validator's measured record for the head, `measured @<sha7> <claim>: <base> -> <head>`. See [Worktree flow](#worktree-flow). |
| `desk wt hold <slug> "<why>"` | Holds a branch: `wt merge` refuses it and `wt merge --ready` skips it until `desk wt unhold`. Posts the note `hold: <why>`. See [Worktree flow](#worktree-flow). |
| `desk wt unhold <slug>` | Lifts the hold with the note `hold lifted`; prints `<slug> is not held` and posts nothing when the branch is not held. See [Worktree flow](#worktree-flow). |
| `desk stream <slug> <task-file> --budget <usd> [--todo T-n] [--desk] [--repo <id>] [--max-turns <n>] [--dry-run]` | Starts a detached headless Claude session that claims, implements, reviews and merges (in a `merge: "review"` repo it stops at the verdict). See [Streams](#streams). |
| `desk tokens [hours] [--json] [--session <id8>\|self] [--by-worktree]`, `desk tokens --verdicts [--json]`, `desk overlap` | Token use from Claude transcripts and Copilot sessions; `--verdicts`: first-pass MERGE rate and fix rounds per kind and reviewer model from the whole board. Files changed by two open worktrees. The plain listing ends with a `filter: <calls> calls, saved ~N tokens (P%)` line when the token filter has logged savings in the window (`filter-savings.jsonl`). See [Tokens and overlaps](#tokens-and-overlaps). |
| `desk skills [hours=168] [--json]` | Skills used in the window (a Skill call or a read of a `SKILL.md`), with the count per agent, and the installed skills no session used (`Unused in <hours>h`). Installed skills come from the kit's `skills/` and the `.claude/skills` and `.github/skills` folders of the desk and each repo. |
| `desk lenses <slug> [--json]` | The stack lenses a worktree's diff and its todo's kind match, one `<lens>: <reason>` line each, then a `critical` line when a changed file matches the repo's `critical` globs (not a lens), then `big: yes|no` (more than 300 changed lines outside test files, or a file pushed past 1000 lines) and `review:` (the reviewers to start, `reviewer at <task>` such as `reviewer at review-light`). `--json` carries the same entries. See [What is in the kit](kit.md#what-is-in-the-kit). |
| `desk init [--repo <id>=<path> ...] [--worktrees <dir>] [--harness claude,copilot] [--profile developer\|research] [--with comms] [--comms-root <path> \| --comms-url <url> --comms-channel <name>] [--no-install]` | Makes the current folder a desk. See [Quickstart](../README.md#quickstart). |
| `desk sync [<checkout>...]`, `desk workspace` | Write harness files, including the `Notification` hook (matcher `permission_prompt\|idle_prompt`, runs `scripts/waiting-stamp.mjs` with the scratch folder); write the VS Code workspace and hide the kit's plumbing in the desk folder (see below). |
| `desk settings [--json]`, `desk settings set <key> <value> [--team]`, `desk settings reset <key> [--team]`, `desk settings test notify` | Resolved model and effort per task id, the cache keys, `leads`, `mergeWip` and `tokenFilter` (`on` or `off`, with its state and the 7-day saving), `notifyUrl` (shown as `set`/`unset`, never the URL), `notifyFormat` and `decidePrompt` (user file only), each with its source layer, the config's `profile`, `addons` and role names (`unset`/`none` when absent; `null`/`[]` in `--json`), plus warnings. `--json` adds `keys`, one entry per settable key except the user-only notify keys. Without a subcommand it writes nothing; `set` and `reset` write your settings file, or with `--team` `desk.config.json` (a cache key goes to the desk's `.claude/settings.json`). `test notify` sends one test ping and prints the status and host, exiting non-zero on a failure or with no `notifyUrl`. See [User settings](settings.md#user-settings). |
| `desk comms signin\|signout\|whoami [--no-browser]` | Signs you in to the comms service in `roles.comms.url` (backend `http`), signs you out, or shows who is signed in. See [Comms sign-in](#comms-sign-in). |
| `desk comms doctor [--json]` | Checks the comms chain link by link and names the first broken link's fix; exit 1 when a row fails. `--json` prints the rows. See [Comms sign-in](#comms-sign-in). |
| `desk check` | Runs the kit's tests, `claude plugin test` and `claude plugin validate`, and parses the JSON configs (the desk's own `desk.config.json` is loaded as the other commands load it, so a value they refuse fails the check). On a `review` repo it also reads the server's branch protection through `gh api` and flags a changed `merge` setting (warnings only; a `direct` desk runs one or two local `git show` calls for that flag and no `gh`). Warns when `kitVersion` differs from the installed kit, and for each desk-file line that breaks its schema (`schemas/`). With kit tests it is refused outside a check slot, CI (`CI` or `GITHUB_ACTIONS`) or the owner's `DESK_ALLOW_SUITE=1`. |
| `desk home [--scratch\|--json]` | Prints the desk folder; exits 1 outside a desk, or when `DESK_HOME` names a folder without `desk.config.json`. `--scratch` prints the desk's scratch folder instead (absolute), creating it. `--json` prints one line, `{"home", "scratch", "suiteLines", "tiers"}`: the desk folder, the scratch folder (created; `null` when the config does not load), each repo's `check` and `quickCheck` lines, and `tiers`, each agent type's lowest `model/effort` over the settings rows (`null` when the settings do not resolve). The Claude plugin asks it once at session start. |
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

### Comms sign-in

`desk comms signin|signout|whoami` signs you in to the comms service in `roles.comms.url` (backend `http`). The
sign-in code comes from the comms add-on in the desk's kit. A kit without `addons/comms/core/cli.mjs` gets
`the comms add-on is not installed`.

- `desk comms signin` prints the identity provider's sign-in URL and opens it in your browser. With `--no-browser` it only
  prints the URL, for a headless machine or SSH. The browser returns to `127.0.0.1:<callbackPort>` on the machine
  that runs the command, so over SSH forward that port. When it is done, it prints who you are. It signs in again
  when you are already signed in, and the new session replaces the old one.
- `desk comms whoami` prints your display name and identity, the issuer's host, the service URL the session belongs to, and
  one line per channel you can reach, with your role in it. Without a session it exits 1. It also exits 1 when the
  comms service or the sign-in service cannot be reached, and the message points to `roles.comms.url`.
- `desk comms signout` deletes the session file. It exits 0 when there was none.

The `roles.comms` keys it reads: `url` (the service's base URL), `clientId` (default `agent-desk`) and
`callbackPort` (default 8765). The VS Code extension uses the same port, so only one of them can sign in at a time.
When the port is taken, the message names `roles.comms.callbackPort`.

The session lives in `comms-session.json`, next to your user settings file (`AGENT_DESK_SETTINGS`, else
`~/.agent-desk/settings.json`). With `AGENT_DESK_SETTINGS` set but empty, the session has no folder, so every
sign-in action (`signin`, `signout`, `whoami`) exits 1. It holds the service URL, the client id, the issuer and the refresh token, and is
used only for that URL and client id. The access token stays in memory. On Linux and macOS the file has mode 0600,
and a file others can read is refused with the `chmod 600` command that fixes it. On Windows the file is not checked:
under `%USERPROFILE%` your profile's permissions protect it, but with `AGENT_DESK_SETTINGS` in another folder the file
gets that folder's permissions.

Errors are fixed text: the service's own words are never shown, and no output holds a token or the sign-in code.

`desk comms doctor` checks each link comms needs, in order: the config, the server entry `desk sync` writes, the
add-on install and `root` (backend `folder`), the service's `/health`, its sign-in metadata, its sign-in prompt and
your session file (backend `http`). Each row reads `ok`, `fail` or `skipped`, and a failing row says how to fix it.
It exits 1 when a row fails. `--json` prints the rows as a JSON array of `{ id, state, text, fix }`. It runs for
either backend and without the add-on. It sends no token, follows no redirect, gives each request 5 seconds and
never shows what the service answered beyond the status code.

### Worktree flow

`desk wt check` is the slot route for full suites. In a desk the Claude plugin denies a whole-suite `npm test`, `npm run test` or `claude plugin test` (without `--file`), and a repo's configured `check` or `quickCheck` line run directly, and points to `desk wt check`. Targeted forms (`node --test <file>`, `npm test -- <files>`, `node <kit>/scripts/plugin-test.mjs <file> [dir]`) and `desk wt check` itself stay allowed. The one-file plugin run is the script, not `claude plugin test --file`: that form exits 0 on a failing test, so the guard denies it, while the script exits 1 on a failing test, a missing report or an empty result list (`<kit>` is `${CLAUDE_PLUGIN_ROOT}` or `<desk>/node_modules/agent-desk`). The guard also denies `desk wt finish`, `wt check`, `wt rebase`, `wt whole` and `wt prove` run under `timeout` or `gtimeout` in Bash or Monitor: their check takes minutes, the wrapper kills it partway, and it then runs again. Run them without the wrapper. `timeout` around other commands and `desk wt ci --max <n>` stay allowed, and PowerShell has no such wrapper. The guard fails open on broken hook input. A command it cannot read (an open quote, or a `${...}` that holds `\`, `$(`, a backtick or another `${`, holds a quote inside `"..."`, or leaves a quote open) is denied when its words, cut at every separator, or its words read with each `${...}` ending at its first `}`, name a suite run or one of those checks under `timeout`: write it without the nested quoting. Nothing is denied outside a desk, and the config lines are read at session start.

`wt` and `stream` each take only their own flags: they exit 1 on an unknown flag or a value flag without
its value.

- **`wt new`**:
  - Branches `<branchPrefix><slug>` from `origin/<defaultBranch>` (`--base <ref>` starts from another
    ref; a repo with no `origin` starts from its local default branch).
  - Refuses the slugs `whole` (see `wt whole`) and `stack` (the stack PR's branch, see `wt merge --ready`) before anything is fetched or claimed.
  - Then refuses, before any fetch or claim (the `--pr` form too), while a whole run holds the quiet box: `a whole run holds the box (<repo> <sha7>, <n> min so far): start after it`.
  - Refuses next, before any fetch or claim, when `mergeWip` branches (default 3) already hold a `MERGE @` verdict and wait to merge. A held branch (`wt hold`) does not count. The error names them; run `desk wt merge --ready`, or pass `--force`.
  - Writes the settings and posts a claim.
  - Copies the repo's optional `copy` paths (relative; gitignored files such as `.claude-plugin/types`) from the main checkout, skipping any that is missing.
  - Runs `install`, then `build`. `--no-build` skips the build.
  - When the repo sets `portBase`, gives the worktree a block of 10 ports no other open worktree of the desk holds, keeps it as `git config branch.<branch>.deskPort`, names it on the `Ready:` line (`, port <p>`) and sets `DESK_PORT` for every step the desk runs there. Removing the branch frees the block.
  - Slugs are desk-wide: a slug already open in another repo is refused.
  - `--pr <repo>#<n>` starts from a teammate's open PR onto the default branch instead (see below).
- **Reviewing a teammate's PR**: `desk wt new <slug> --pr <repo>#<n>` (the form the Teammate PRs line prints) only fetches
  `refs/pull/<n>/head` into a worktree on `<branchPrefix><slug>`: no upstream, no copy, install or build, no git hook, and no settings written in it (`desk sync` and the `.code-workspace` leave it out).
  `finish`, `rebase`, `merge` and `stream` refuse it; the desk never pushes it to `origin` or to their branch, so it never starts CI for it.
  Its Open branches row in `desk status` reads `review <repo>#<n>` with CI `-`, not `not pushed`.
  The orchestrate skill's Teammate PR section reads the diff with a read-only `reviewer` first. Only then do the install, build, tests and the check
  run, and they run the PR's code on this machine with your rights: your files, credentials, tokens and network. Review only PRs from people you trust.
  Findings stay local (the board verdict and a report in the scratch folder) and are posted to GitHub only through the `post-review` skill, as one COMMENT review under your account (or, in a follow-up, replies in its threads and one PR comment), after you confirm. Do not start a Claude
  session by hand inside that worktree: it would load the PR's own settings and hooks. A self-hosted runner such as `adesk` is not isolated
  from this machine, and GitHub's own `pull_request` workflow already runs collaborators' PRs on it; require approval for outside collaborators' workflow runs in the repo's Actions settings.
  End with `desk wt discard <slug>`; after a newer push, discard and run `wt new --pr` again.
- **`wt finish`**:
  - Refuses uncommitted changes, and refuses a worktree that is not on `<branchPrefix><slug>`.
  - Before it rebases or posts anything, refuses a branch with no `changelog.d` fragment (the merge's fragment gate; `wt rebase` too), leaving the head and the board as they were. After any rebase, before the push and before taking a check slot, when the diff touches a bookkeeping file, it runs the repo's `bookkeepingCheck` and refuses on failure, also when the check is skipped after a clean rebase.
  - Prints the diff guard's warnings (and refuses on the findings below), runs the repo's `prePush` command if set (in the worktree, just before the push; non-zero refuses it, `wt rebase` too; a repo with no `origin` skips it), then pushes. Only then does it run `check` (the repo's `finishCheck` picks it: `full` by default, `quick` runs `quickCheck`, `first-full` runs `check` until the slug has a passed check; a quick run's board lines end in ` (quick)`, a full run's final line in ` (whole)` or ` (selected)` as the check reports in `DESK_CHECK_SCOPE`, else ` (full)`), concurrently with the CI wait on the pushed head (the check gets the slug's last passed sha as `DESK_CHECK_SINCE`, so a quick check selects from the commits since it; after a clean `wt rebase` it gets the rebased head instead, see `wt rebase`), and posts a board line `check <sha7> queued (full)` as it starts, `check <sha7> running (full)` once the check holds a slot, then `passed` or `failed` with that tag, and after `passed` a `check <sha7> retried: <path>` note per file the check's flake retry re-ran. It exits 0 only when CI is green and the check passed; a failed check exits 1 (`check failed: ...`) with the head already pushed. A repo with no `origin` just runs the check and posts the same `queued`, `running`, then `passed` or `failed`, board lines. The check (and `prePush`) is stopped with its process tree after `DESK_CHECK_TIMEOUT` seconds, else the config `checkTimeout`, else 3600; its output goes to `<scratchDir>/<slug>-check.log` (`<scratchDir>/<slug>-prepush.log` for `prePush`), written as it arrives and overwritten per run; the path is printed at the start as `check log: <path>` (`prepush log: <path>`). A failed run's log is also copied to `<scratchDir>/<slug>-check-failed-<sha7>-<ms>.log` (`<scratchDir>/<slug>-prepush-failed-<sha7>-<ms>.log` for `prePush`), which no later run overwrites; the failure prints that path as `check log: <path>` above the output's last 15 lines. At most `checkSlots` (default 2) such checks run at once on the machine, across desks; another waits for a slot, prints `waiting for a check slot (held by <slug>, <n> min)` about once a minute while CI is still watched, and starts its time limit only once it holds the slot. A full check (the repo's `check`, from `wt finish`, `wt rebase` or a plain `wt check`) takes a freed slot before a quick check, a `-- <cmd>` check or a `wt prove` suite, and among full checks the one nearer its merge goes first, then the one that began waiting first. `wt finish` ranks its check when it starts: first for a branch with a `MERGE` on its head that is 0 commits behind its base, last for a branch that is behind and shares a changed file, outside the bookkeeping files, with another open worktree (it rebases and checks again), otherwise in between; a `FIXES NEEDED` on the head puts the check last; the verdict is read again during the wait, so a later `FIXES NEEDED` moves it back and a `MERGE` moves a 0-behind branch first; a running check is not stopped. A check given no rank is written as in between (a record from an older kit has none and is ordered by when its wait began alone). A check that lets a full one go first prints `waiting for a check slot (full check of <slug> first)` instead, with `, nearer merge` before the closing bracket when that one is ahead by rank. A check whose repo's `fastLane` command calls it small may take one reserved fast slot instead (see `repos[].fastLane` in [config](config.md)). While a whole run (`wt whole`, `wt check --whole`) holds the quiet box, no other check takes a slot, numbered or fast: each waits and prints `waiting for a check slot (whole run of <repo> <sha7>, <n> min)`, and the checks already running finish first. A later `wt finish` or `wt rebase` of the same worktree on another head stops the older one, whether its check holds a slot or still waits for one, and takes over the slot; the older one exits 1 without posting a check result, and posts `check <sha7> stopped: replaced` instead (`stopped: killed` when Ctrl+C, a SIGTERM or a SIGHUP (a closed terminal) ends a finish that waits for or holds a slot; a hard kill on Windows posts nothing). `wt merge` reads a head whose newest check line is `stopped` as not checked. A `wt finish` on a head whose check is already queued or running exits 1 before anything else, naming `desk wt ci <slug>`, and leaves that check alone. With an `origin` and no `--rebased`, `wt finish` fetches first and, when the branch is behind its base, runs `wt rebase` in its place (same carry, check skip and push); a git lock the rebase cannot take is tried 3 times, 2 seconds apart (`DESK_LOCK_WAIT_MS` changes the pause), printing `git lock <path> held; try <n>/3 after a wait` before each retry. Under a quick check (or no check), a lock that stays or a conflicting rebase is aborted, and it prints `Behind <base> by <n>; git could not take the lock <path>, finishing on the old base` (or `the rebase conflicts`) and finishes the old head. Under a full check `wt finish` exits 1 with no `check` line and no push, since that head cannot merge: for a conflict, rebase by hand (`git rebase <base>`), then run `desk wt rebase <slug>`; for a lock that stays, run `desk wt finish <slug>` again once it is gone. A full check is also refused, by `wt finish` and `wt rebase` before either fetches or rebases, while the branch adds an `openspec/changes/<name>/` that is not archived: the close-out commit would move the head. A branch whose whole diff is under `openspec/changes/` is exempt, and `wt check <slug> -- <cmd>` still runs mid-work. `wt merge`, `wt remove` and `wt discard` stop the worktree's finish check the same way and wait up to 5 s for it to exit; a `wt check` and a whole run keep their slots. A check whose worktree head moved after the push (before it starts, or when it fails) is cancelled the same way: exit 1 with `check cancelled:`, no `passed` or `failed` line and no kept log. A second `wt finish` on a head whose newest check line is `skipped: clean rebase`, whose links lead to a passed check (the merge gate reads it the same way), with a counted `MERGE` naming that head and no blocker on it, keeps the `skipped` line, runs no check and leaves CI to decide. With the repo's `carryPaths` set (see [config](config.md)), a `wt finish` whose check passed carries the reviewed head's `MERGE` to the new head when every commit since that head only touches those paths, holds no merge commit and has no blocking verdict on the new head: it posts `MERGE @<new7> carried from @<old7>, verdict of <who> (<rank>); bookkeeping only` and prints `Carried MERGE to the new head: ...`. A later finish never stops a `wt check`. A `wt finish` killed from outside (Ctrl+C, a closed session, or on Windows `taskkill` of its pid without `/T`) takes its check's process tree down with it within a few seconds. Use `--rebased` (`--force-with-lease --force-if-includes`) after a rebase; a push git rejects as
    non-fast-forward says so. `--rebased` never overwrites remote commits the branch has not seen (a fresh worktree over an old
    remote branch of the same name): integrate them (`git rebase origin/<branch>`) or, only if nobody else pushed to it, delete that remote branch.
  - The diff guard reads the branch's diff against the merge base and prints one `guard: <file>: <what>` line per finding: an added
    `@ts-ignore`, `@ts-expect-error` or `eslint-disable` (not in prose files), an added empty `catch`, an added skipped test
    (`.skip(`, `xit(`, `xdescribe(`, `{ skip:`), a deleted test file, or a test file that removes more `assert`/`expect(` lines than it adds.
    A test file that adds `.only` and a deleted test file refuse the finish before the push; the other findings only warn. A deleted test file is allowed when its code file (same name stem, not a fixture or prose file) was deleted too, or when the diff adds new test files with at least as many `assert`/`expect(` lines (a split). Only a file whose name says so counts as a test (`.test.`, `.spec.`, `_test`, `test_*.py`, `FooTest.java`); a fixture or helper under `test/` does not. The guard fails closed: if it cannot read the diff, the finish is refused.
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
- **`wt check <slug> [--quick|--whole] [--dir <path>] [-- <cmd...>]`**: runs a check in a machine-wide check slot, the same slots `wt finish` uses (`checkSlots`), in the worktree or in `--dir`. Plain `wt check` runs the repo's `check`; `--quick` runs `quickCheck`, or `check` when `quickCheck` is empty; `-- <cmd>` runs that command instead. One argument after `--` is run as a shell line, as written. Several arguments keep their boundaries. For cmd.exe on Windows, each one that holds a space, a tab, one of `| & ; < > ( )`, or nothing is quoted with `"`. For sh elsewhere, each one that holds any character other than a letter, a digit or one of `_ @ % + = : , . / -` (or nothing) is quoted with `'`, so quotes, backticks, `$`, globs and `\` reach the command as written. So `-- node --test --test-name-pattern "same head" x.test.mjs` passes `same head` as one argument. An argument that is a whole operator (`&&`, `||`, `|`, `;`, `>`, `>>`, `<`) stays bare and still chains. On Windows an argument that needs quoting and holds a `"` is refused before a slot is taken; pass the whole command as one quoted argument instead. With no command to run it exits 1. It runs with uncommitted changes, exits with the command's own code, and posts no board line, except in the plain form on a clean tree (no `--quick`, no `--`; untracked files make it dirty). There the newest board line of this repo whose sha is HEAD's, under any slug, is read first. If it is `passed (whole)`, `wt check` prints it as `check reused: ...` and exits 0, with no slot and no run; a `(full)`, `(selected)`, `(quick)` or bare line, or a newer `failed`, runs the check as before. A run that passes and reports `whole` in `DESK_CHECK_SCOPE` posts `check <sha7> passed (whole)` under the slug (only if HEAD and the tree are unchanged after the run), so a later `--dir` run on that sha reuses it; for the slug's head it is also the newest check line the merge gate reads. A check that selects tests from the branch's diff (agent-desk's `scripts/check.mjs --quick`) reports `selected` there, so the plain form posts nothing for a branch head. `--whole` is the plain form run as a whole run: the repo's `check` with `DESK_CHECK_WHOLE=1` and no `DESK_CHECK_SINCE`, so such a check runs every suite and reports `whole`, and a pass on a clean tree posts `check <sha7> passed (whole)` under the slug. This is how a branch merges under a red whole run (see the merge gates below). `--whole` with `--quick` or `-- <cmd>` is refused. A `--whole` run takes the quiet box, as `wt whole` does (below). Every other form clears an inherited `DESK_CHECK_WHOLE`. A passed run also posts a `check <sha7> retried: <path>` note per flake-retried file. The output goes to `<scratchDir>/<slug>-wt-check.log`, and the path is printed as `check log: <path>`; a failed run is also kept as `<scratchDir>/<slug>-check-failed-<sha7>-<ms>.log` and the failure prints that path. It waits for a slot like `wt finish` does. The time limit is the same (`DESK_CHECK_TIMEOUT`, else `checkTimeout`, else 3600 seconds) and starts once it holds the slot. Agents run the final check and full-suite proofs this way, so they share the slots. A whole suite (`scripts/test.mjs` with no files, `scripts/check.mjs` run paths, `desk check` with kit tests) runs only inside a slot like this one, in CI (`CI` or `GITHUB_ACTIONS`), or with the owner's `DESK_ALLOW_SUITE=1`. The suite guard hook denies the ordinary inline forms of setting it (or `CI`, `GITHUB_ACTIONS`) in an agent command; it does not guard against deliberate evasion.
- **`wt whole [--repo <id>]`**: runs the repo's `check` on the default branch's head as a whole run. `--repo` names the repo; without it, the only git repo. It refuses a repo with no `check`. It fetches, then puts `origin/<defaultBranch>` (the local default branch with no origin) in a detached worktree `<worktreesDir>/<worktreePrefix>whole`, made on the first call and moved there on each later one; the main checkout is never touched. The slug `whole` is reserved: `wt new whole` is refused, and the worktree is never listed as an open branch. If the board holds `<sha7> passed (whole)` for that head as the newest check line of this repo for the sha, under any slug (a branch's `wt check --whole` posts one), `wt whole` prints it as `check reused: ...` and exits 0, with no slot and no run. Otherwise it runs the repo's `copy`, `install` and `build` in the tree, then the `check` in a check slot with no `DESK_CHECK_SINCE`, `DESK_CHECK_WHOLE=1`, a fresh `DESK_CHECK_SCOPE`, and posts `check <sha7> passed (whole)` or `failed (whole)` under the slug `whole` (`stopped: taken over` when its `slot-whole` record is taken over or removed, `stopped: killed` when a SIGINT, SIGTERM or SIGHUP ends it, in place of a result), and after `passed` a `retried: <path>` note per flake-retried file. The check runs in the quiet box: the run takes the `slot-whole` record (it waits while another whole run holds it), waits until no check holds a numbered or fast slot, then runs alone. While it holds the box, every other check waits with `waiting for a check slot (whole run of <repo> <sha7>, <n> min)`, and `wt new` and `desk stream` are refused. A whole run that died blocks nobody. A check that writes `selected`, or nothing, to `DESK_CHECK_SCOPE` has not run whole: `wt whole` exits 1 with `the check did not report whole` and posts no line. A failed run is kept as `<scratchDir>/whole-check-failed-<sha7>-<ms>.log`, and files one fix todo `Red whole <repo> <sha7>: <first failed line>` (area the repo, kind `fix`, the line the first non-blank one of the check's tail, with secrets masked as `***` and control characters removed, cut to 80 characters) with a `range: <last whole pass sha>..<sha>` note (`no whole pass yet..<sha>` when none) and a `log: <kept path>` note. None is filed while an open `Red whole <repo> ` todo has a `range:` note with the same start, so a second red on the same broken range files nothing, while a red after a whole pass files a new one. A failed todo write only warns. Until a whole pass reaches the default branch, `wt merge` holds (see the gates below). `wt finish`, `wt rebase`, `wt check` and `wt whole` all run the check with `DESK_WHOLE_CHECK` set to the repo's `wholeCheck` (`branch` or `batch`), replacing any inherited value; the kit only passes it, and the repo's check decides what to do with it. `wt whole` and `wt check --whole` also set `DESK_CHECK_WHOLE=1`, and `wt finish`, `wt rebase` and every other `wt check` remove an inherited one; a repo's check that selects tests runs every suite when it is `1`.
- **`wt rebase`**: refuses what `wt finish` refuses, fetches, rebases on `origin/<defaultBranch>`, then runs the
  `wt finish --rebased` path (`--force-with-lease --force-if-includes` push, then the check during the CI wait). A stacked worktree (`wt new --base <branch>`)
  rebases on that branch instead, and its gates read the branch's range, until the branch is merged: then it rebases on the default branch. An `agent/<parent>` branch counts as merged once its worktree is gone (`wt merge` removes it) or the branch itself is gone, never because it is an ancestor of the default branch (a parent with no commits yet is one); any other branch counts as merged once it is such an ancestor. A conflict aborts the rebase and leaves the
  worktree at its old head (the message says to rebase by hand, then run `desk wt rebase <slug>`). A git lock it cannot take is tried 3 times, as in `wt finish`; a lock that stays fails the same way as a conflict, naming the lock and saying the rebase did not run after 3 tries. It runs `git range-diff` from the reviewed commit (the sha of the newest board verdict,
  else the head before the rebase, said so) to the new head and prints whether only context changed or which
  commits differ, plus the old and new head (when the reviewed commit is the head or an ancestor of it, it skips range-diff and says it is unchanged), and names the verdict word (`MERGE`, `FIXES NEEDED`) of the reviewed commit.
  It carries a verdict only after a clean rebase: when the push step did not fail, the check passed, CI is not red (green or still running), the newest verdict (re-read after it) is
  `MERGE` on the reviewed commit with no blocker on it, and the range-diff from the reviewed commit pairs every commit with `=` or with a `!` whose own `+`/`-` lines are byte-equal (only context changed), it posts
  `MERGE @<new head> carried from @<reviewed commit>, verdict of <from> (<reviewer>); clean rebase, every patch equal` (`context changed` in place of the last words when a patch was only re-contexted) and prints
  `Carried MERGE`. A context-only pair carries only when `wt rebase` did the rebase itself: after a rebase by hand (its own rebase is then a no-op) only an all-`=` range carries, and it prints `Not carried: ...` with the range a verifier reads. When that holds before the push (every patch `=`, none merely re-contexted, a `MERGE` it would carry, a `check ... passed` line on the old head, or a `skipped` line on it whose links lead to one, and the repo has `origin` and `gh`), it runs no local check: it posts `check <sha7> skipped: clean rebase of <old7>` and CI decides the new head. `wt merge` counts a `skipped` head as checked only when its links lead to a `passed` line. Any other rebase runs the check as above, and prints and posts a board note `Check not skipped: <reasons>` naming the conditions that failed. An owner's unstamped `MERGE` is carried too, and the carried line is posted `from: owner`. The text names who gave the verdict but copies none of its words; a second rebase keeps the
  original reviewer. A commit range holding a merge commit carries nothing (range-diff skips merges). Anything else (a `!` that is not context-only, a `<` or `>`
  commit, another verdict, a failed check) posts nothing and prints `No verdict posted`: `wt merge` still needs
  `MERGE @<head>`. While CI of the new head runs or has no run after a clean rebase whose check `wt finish` skipped, `desk status` shows the kept `MERGE` as `MERGE carries on CI`, without the `old head` mark. `wt finish --rebased` never carries a rebase: only `wt rebase` does. It says "Already up to date" and pushes nothing only
  when the head did not move, origin's branch already equals it and the newest verdict names the head or is not `MERGE`; otherwise it pushes and checks (a `MERGE` on an older commit still gets its carry). The push uses
  `--force-with-lease --force-if-includes` (Git 2.30 or newer), so a commit pushed to the branch from elsewhere makes it fail.
  When `wt rebase` moved the head itself, the old head stands on a passed check, and the range-diff of the slug's newest passed head against the new head pairs every commit with `=` (no merge commits, no `!`, context-only ones included), it posts the note `rebased @<new head> equals passed @<passed head>`. A later `wt finish` then hands its check the rebased head as `DESK_CHECK_SINCE`, so a quick check selects only from the commits added since. That holds while no newer `passed` line follows the note and the rebased head stands on a passed check (its own, or a `skipped` line that leads to one); otherwise the check gets the last passed sha as before. A rebase by hand gets no note.
  The proof moves the same way. When `wt rebase` moved the head itself, the slug's newest `validation n/m/k` line names the old head, and the range-diff of that head against the new head pairs every commit with `=`, it posts the same line for the new head (same counts, same not-verified names) and the note `validation carried from @<old head>`. The merge gate then reads the proof for the new head instead of calling it `stale`. A validator's `measured` line is not carried, so a carried `0/0/k` proof reads `unproven` until a validator measures again. Nothing is carried after a rebase by hand, with a `!` pair, or when a `MERGE` is carried, since the carried `MERGE` already makes the proof count.
  With the repo's `rebaseTest` set (see [config](config.md)), a rebase that changed code runs it before the push: a rebase by hand, or one where a `!`, `<` or `>` pair shows a commit's patch changed. It runs after `bookkeepingCheck` and before `prePush`, outside a check slot, with the files of those commits in `DESK_REBASE_PATHS` (after a rebase by hand, the range-diff compares `origin/<branch>` with the new head; with nothing to compare, every file of the branch's diff). A failure exits 1 with `rebase test failed: fix the resolution, then run desk wt rebase <slug>`: nothing is pushed and no verdict or `check` line is posted. A clean rebase runs nothing.
- **`wt merge --ready`** (no slug) merges every worktree whose newest verdict is `MERGE @<sha>` (not `MERGE AFTER FIXES`), oldest verdict first. Only verdicts after the slug's last `merged` line, or `release` line that says `discarded` or `removed`, count: a reused slug, or one whose worktree was not removed after its merge, waits for a new review. For each it runs
  `wt rebase`, then `wt merge`. It skips up front a held branch (`<slug> (held: <why>)`, see `wt hold`; it is not rebased, joins no stack and gets no wave wait) and a slug another session claims, and skips a
  branch whose rebase or merge throws (a PR worktree, a conflict, red CI, a failed check). It prints `merged: ...; skipped: <slug> (<reason>), ...` and exits 1 if
  anything was skipped, else 0. A slug on either side of `--ready` fails.
  A repo with a `check`, `gh` and an `origin` stacks two or more ready branches instead (`lib/stack.mjs`), and a lone one as a stack of one only in a repo with `wholeCheck: "batch"`; any other repo, and a lone branch without `wholeCheck: "batch"`, takes the path above.
  A `merge: "review"` repo cannot merge on the desk, so its stack goes up as a PR. The desk pushes the stack's tip to `<branchPrefix>stack` and opens one PR from it to the default branch. The tip's own branch is pushed for its CI and then pushed back to its own head, so every member's branch on origin ends where it began. It reads each member's `<slug>-findings.md` from `--findings <dir>` (default: the desk's `scratchDir`); a missing file, or one older than the member's newest `MERGE` that was not carried, stops the cut before any check and names the slug. A lone ready branch in a review repo gets its own PR instead, as `wt merge <slug> --findings <dir>/<slug>-findings.md` would open it. `wt merge <slug>` on a member of an open stack PR is refused: members close with `--ready`. While a stack PR is open the command prints `stack PR #<n> open: <url>; waiting: <slug>` and cuts nothing. Once the PR's merge is on the default branch it closes the members. Every merged stack PR is checked this way, not only the newest; one that `gh pr list` leaves out is looked up by its number. Commits that GitHub's Update branch merges in from the default branch do not count as changes after the tip. If the merged PR fails a test, nothing closes and the summary names the PR, the test and the members. When its head no longer holds the noted tip (as after GitHub's Update branch), it has no merge commit, it cannot be looked up, or a fetch fails, the members' code may already be on the default branch: none is cut again, and the summary says to check the PR, then merge or discard them by hand. When only its merge commit is missing from the default branch, the members stay candidates and are cut again into the next stack PR. A member whose worktree could not be removed after its close is not ready again, so it is never cut again: the warning at the close names `desk wt discard <slug>`, which removes it. An open or merged stack PR that no member note names (a run stopped between its push and its notes) cuts none of the members its `stack: a, b` title names, except a slug merged or discarded since that push; the summary says to merge or discard them by hand, or for a merged PR to discard them. A ready branch with its own open, merged, or closed-at-its-head PR is sent to `wt merge` instead of being stacked, with its findings file when that is neither missing nor stale. A per-repo lock stops two runs at once.
  A stack of one whose tip check fails is skipped as `<slug> (tip check failed twice)`, not merged the plain way.
  A lone ready branch in a repo with `wholeCheck: "batch"` waits up to `waveWait` minutes while another branch of the repo that is not held holds an open claim: it prints `wave waits: ...` with the time to run it again, and exits 0 (see `repos[].waveWait` in docs/config.md).
  - A branch joins the stack only when, on its current head, it has a `MERGE` at the review tier, a clean check, CI success and no unverified claim. One that fails this is skipped with its reason. A stack of one still gets the whole run on its tip; with none left, nothing of that repo merges.
  - The order puts branches that share no changed file with another candidate first, then each overlapping branch followed by its partners, oldest verdict first within each. Bookkeeping files (`changelog.d/`, `openspec/inventory.md`, `docs/commands.md`, `test/spawn-budget.json`) do not count as overlap.
  - Each branch is rebased onto the one below it, the first onto the default branch. A branch whose rebase conflicts, or whose `MERGE` cannot be carried, is reset to its old head and skipped. The next branch goes onto the same parent.
  - The check runs once, whole, on the top branch (the tip), with CI on the tip. A failed check is run once more, unless CI on the tip is red. Every other member gets `check <sha7> stacked: whole pass on <tip7>`.
  - Before the push each member passes the `wt merge` gates, and the main checkout must be on the default branch, clean, and not ahead of the tip. Then the tip is pushed to the default branch once, the carried `MERGE` lines and a `merged` line per member are posted, and the worktrees are removed.
  - If anything stops the stack before the push (a red or twice-failed tip run, a gate, a refused push), every member is reset to its old head and merged one at a time, as above. The summary adds `stack fell back: <why>`. A member whose head or tree moved during the stack is left alone and listed as skipped.
  - After the push the summary adds `stacked: <n>, whole run on <tip7> (<m> min), <n-1> whole runs saved`, plus `left alone after the merge: <slugs>` for a member that moved after the run. A failure after the push is listed as `stack close (...; the push is done)` and fails the exit code, not the merge.
- **`wt merge`** needs all of these:
  - the branch is not held: this gate runs first, and refuses with `<slug> is held: <why>; lift it with desk wt unhold <slug>` (see `wt hold`)
  - the branch is pushed
  - CI is green
  - the newest `check` board line for that head is not `queued`, `running` or `failed` (a later `passed` on the same head clears it; an earlier one does not)
  - the newest counted board verdict for the slug is `MERGE @<sha>` and covers the branch head (a MERGE from an agent that does not count is skipped; the refusal names the agent that posted it)
  - when the repo has a check: a `passed` check line for the head, or a `skipped: clean rebase` line whose links lead to one
  - a `changelog.d/T-<n>.md` fragment, when the base keeps a `changelog.d/` folder (docs-kind todos are exempt, and so is a slug with no todo whose diff changes only prose files)
  - the diff guard's refusals (an added `.only`, a deleted or renamed-away test file) on the branch's diff against the base, for a push that skipped `wt finish`
  - the verdict floor: a `MERGE` after a ranked `FIXES NEEDED` counts only at that model and effort or above, so a fix-verify runs at least at its reviewer's rank (the main session and the owner are exempt; a `merged` line or a discard resets it). With the Claude plugin, a verdict that names a rank is ranked by the model and effort its poster ran at, as the plugin stamped them, not by the words typed; a stamp with no effort keeps the text's. A main-session line keeps its text rank. `wt merge` also needs at least one counted verdict in the cycle at or above the `review` row of `desk settings` (the review tier); the head `MERGE` counts, and so does an earlier review that a verifier's `MERGE` followed. The main session and the owner are exempt.
  - the validation gate: the slug's newest `validation` board line must count no not-verified claim, whatever sha it names; only lines after the slug's last `merged` line or `release` line that says `discarded` count. A slug with an open fix, feature, refactor or perf todo also needs that line, and it must be for the head: its sha is the head's, or the board's carried `MERGE` lines (a clean rebase or a bookkeeping-only commit) lead from its sha to the head. Any other commit after the proof, a docs fix included, is refused with `the proof of <slug> is for <sha7>, the head is <head7>: run desk wt prove <slug>`. A line that counts for the head with 0 verified and at least 1 inconclusive is refused too, whatever the todo's kind (`<slug> has no claim verified (<k> inconclusive)`), until a later line verifies a claim or the validator records a measured claim: `desk wt prove <slug> --measured "<claim>: <base figure> -> <head figure>"`. That line counts only when the board stamps its agent as `validator`, and only for its own sha or a sha the carried `MERGE` lines lead from to the head. `wt merge --ready` skips such a branch
  - the main checkout is on the default branch and clean
  - in a repo with `wholeCheck: "batch"`, fewer than `wholeAfter` merges on the default branch since its newest `passed (whole)` line, counted on its first-parent commits as the base ref stands (a merge a `merged` line `<default>=<sha7>` names counts once, however many commits it brought; in a `merge: "review"` repo every commit counts; lines under another repo id count for nothing). At the limit the merge is refused before the default branch moves, naming the count, `wholeAfter` and `desk wt whole`. A head with its own `passed (whole)` line for the repo passes whatever the count. A direct merge (`wt merge <slug>`, or one branch of a plain `--ready` loop) that brings the count to `wholeAfter` starts `desk wt whole --repo <id>` on the new head in the background, last, after the worktree is removed, and does not wait for it: it prints `whole pass started on <sha7> (wholeAfter <n> reached): log <scratch>/whole-start.log`. It starts none when a whole run of the repo already holds the box (on any sha: they share one worktree) or the repo has no check. A `merge: "review"` merge and a `--ready` stack start none; a stack's tip already passed whole. If the start fails, the merge still succeeds with a warning naming `desk wt whole --repo <id>`
  - in every repo, no red whole run on the default branch: walking its first-parent commits newest first, the first one whose newest same-repo `passed|failed (whole)` line exists decides (a later `running`, `queued` or `selected` line on that sha changes nothing). If it is `failed`, the merge is refused with `merge blocked: whole run red on <default> @<sha7> (T-n): only a head with its own passed (whole) line merges; run desk wt check <slug> --whole` (`T-n` the open `Red whole <repo> ` todo whose `range:` note starts at the same whole pass, left out when none is open), and `--ready` skips the branch with that reason. A head whose newest `passed|failed (whole)` line for the repo is `passed` (`desk wt check <slug> --whole` posts it) merges, even when a later `queued`, `running` or `selected` line from `wt finish` follows it, and its fast-forward puts the pass on the chain, which lifts the hold. In a `merge: "review"` repo the merge happens on the server and makes a new commit, so the head's pass is not on the chain: the hold lifts once `desk wt whole` passes on the new default-branch head. This gate runs before the `wholeAfter` count.

  A sha the base already holds skips the fragment and diff guard gates, so a rerun after a failed close still closes the work.

  Once the gates pass, it pushes the head to `origin` (a failed push leaves the default branch no further than `origin`; re-run;
  a re-run closes the work once the sha is on `origin`), fast-forwards the default branch (ff-only) to it, closes the todos started with
  `--slug`, posts `merged`, stops the worktree's running or waiting `wt finish` check (it frees the slot and waits up to 5 s
  for the check to exit) and removes the worktree. If git refuses to remove it (modified or untracked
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
  that is not a git repository is left alone. Closing a merged PR and `--into` do the same. With the Claude plugin, the call is denied while a review-type descendant of the calling loop (a child, or a lead's reviewer) is pending, running or waiting on its own background work; that guard is not a gate, and Copilot and a hand-run merge are not covered.
- **`wt prove <slug> [--repo <id>] [--fresh]`** runs each `accept: <claim> | <command> | <expected>` note of the slug's open todos
  on detached copies of the head and of a base in the scratch folder. The base is the merge-base (a fix, refactor or perf
  claim; the head's new test files are copied in) or a `red:` test commit of the branch (a feature claim): the newest whose `red: <cmd> | exit <n>` (or `red: <cmd> -> exit <n>`) line names the claim's command, else the oldest (`red:` lines in commits that touch no test file are ignored; a `red: n/a` commit counts whatever it touches); a feature claim's block prints `receipt: <sha7>`, with `, the oldest: no red: line names this command` when it was the fallback. Every claim runs with POSIX `sh -c`, on Windows the `sh.exe` of the Git for Windows that `git --exec-path` names (never one on PATH, never `cmd.exe`); with no such sh it stops before the first claim, posts nothing and exits 1. It prints one block per claim
  (VERIFIED, NOT VERIFIED or INCONCLUSIVE, with both exit codes and output tails), posts `validation <n>/<m>/<k> @<sha7>`
  (n verified, m not verified, k inconclusive) and exits 0 only when every claim is verified. A claim whose expected text says
  `exit 0 on the head and on the base` is verified when it passes on both, for a fix, refactor or feature claim (a feature needs its `red:` commit). A `--test-name-pattern` run that matched no tests is NOT VERIFIED, with a `matched no tests on the head|base` note (a zero-match head skips the base). It is read from the last node test summary, in the TAP or the spec reporter, so a chained `&&` command is judged on its last run. A measured perf claim stays INCONCLUSIVE, since prove does not time a run. A perf claim whose expected text says `fails on the base` or `fails on the red commit` is a test claim and is judged like a fix claim. A docs claim or one under `red: n/a` runs on the head only. A fix or refactor claim whose expected text says `head only: <why>` (a fix that is its own test file, a stability run) also runs on the head only, and its block prints the why for the validator to judge. A claim whose command uses `;` as a separator is INCONCLUSIVE and never runs. Each copy runs the repo's `install`, then its `proveInstall` when set. A command that did not run (it is no program here) is NOT VERIFIED on the head and INCONCLUSIVE on a base expected to fail (one expected to pass stays NOT VERIFIED). A proof that counts for the head, with the same claims, is not run again: the stored claim blocks are printed with today's `RETIRED:` blocks, the board's validation line and a `reused:` line, and nothing is posted; `--fresh` runs it anyway. A claim a planner or the owner retired prints as a `RETIRED:` block with its why, and a retire that did not count (by a session that holds or ever held the todo, or for a claim the todo lacks) prints as an `ignored:` line. When every claim is retired there is nothing to prove (exit 1). `wt merge` refuses a retired claim whose proof came after the newest `MERGE`: review the head again, the reviewer judges each `RETIRED:` block. The copies are removed.
  With `--measured "<claim>: <base> -> <head>"` it runs no claim and builds no copy: it posts the validation line `measured @<head7> <claim>: <base> -> <head>`, prints `board: posted <id>` and the line, and exits 0. The plugin stamps that line with the calling agent, and the merge gate counts it only from a `validator`. A text without a `: ` and a ` -> `, or a line over 120 characters, is refused (exit 1) and nothing is posted. A measured line is never the proof itself: the gate and the reuse read the newest `validation <n>/<m>/<k>` line.
- **`wt merge <slug> --into <other-slug>`** merges the branch into another agent worktree's branch
  (same repo, target clean and on its branch), then closes the source. On a conflict it aborts and
  leaves both as they were. Allowed under both policies; `--findings` is refused with it. `--findings` takes a file, or with `--ready` a directory. A held source or target is refused
  before anything merges (see `wt hold`).
- **`wt remove`** removes a worktree and its branch once the branch is in `origin/<defaultBranch>`
  (`merge` calls it), stops the worktree's running or waiting `wt finish` check, and posts `release`. Like `merge`, it fails (`cd out of <path> first`) when your
  current directory is inside the worktree. If git unregistered the worktree but the folder stayed, it
  retries and finishes the same way as `merge`: branch deleted, `release` posted, a warning if the folder is still held, exit 0.
  After its last refusal and before the folder goes, it runs the repo's `teardown` line in the worktree (`DESK_SLUG`, and `DESK_PORT` when set) for at most 60 s; a failure or timeout prints one warning and the removal goes on. A `--pr` worktree runs none and prints that it was skipped; a folder already gone runs none.
- **`wt discard`** stops the worktree's running or waiting `wt finish` check, drops the worktree and its branch, uncommitted work included, posts `release`, and returns the slug's active todos to open (wt and owner cleared, notes kept), then commits the desk's state files as `<slug> discarded`, the same way as `merge`. It runs the `teardown` line as `wt remove` does.
  It refuses a slug another session holds unless you pass `--force`, and, like `merge` and `remove`,
  runs only from outside the worktree. If only the folder stays (git no longer lists the worktree) it
  retries deleting it for about 4 s, then finishes, with a warning naming the folder if it is still held; if git still lists it, it fails and keeps branch and claim.
- **`wt handoff <slug> --next "<step>" [--todo T-n]`** ends a session's turn on a worktree it keeps open: it writes the
  slug's active todo's `state` from facts (`head <sha>, clean|uncommitted changes, pushed|not pushed, CI <result>, verdict
  <verdict>`, the verdict without its `by` part, since `todo.jsonl` is committed) and `next`, then posts `release`. On a `--pr` worktree the pushed word is
  `review <repo>#<n>` and CI is `-`.
  It refuses a slug another session holds; `--todo` names the todo when none is active on the slug.
- **`wt hold <slug> "<why>"`** stops a branch from merging until someone lifts the hold. It posts the board note
  `hold: <why>`; while that note stands, `wt merge` refuses the branch and `wt merge --ready` skips it, whatever its verdict, check
  and CI say. `wt merge --into` refuses when the source or the target is held, `--force` included. A held branch does not count
  toward `mergeWip` in `wt new`, nor as company in the wave wait. A PR merged on the server still closes its held worktree, and
  `wt merge` prints `<slug> was held when it merged: <why>`. Any session or the owner may hold or lift any branch, claim or not: a hold only ever blocks. A missing why exits 1
  and posts nothing. Only a note that starts with exactly `hold: ` holds; a free-text note such as `HOLD: wait` or `please hold`
  stops nothing. **`wt unhold <slug>`** posts `hold lifted`, and the same head merges again with no new verdict; on a branch that
  is not held it prints `<slug> is not held` and posts nothing. A hold ends with the slug's `merged` or discard line, so a new
  worktree of a reused slug starts unheld. Both need the worktree to exist.

### Merge policy

Per repo, `merge` in `desk.config.json` is `direct` (the default; everything above) or `review`.
Under `review`, agents never merge into a protected branch (every branch outside `branchPrefix`):

- `desk wt merge <slug> --findings <file>` keeps the pushed, CI and verdict gates, then opens or
  updates a pull request whose body has Summary, Why (the todos' title, summary and why, never their
  notes), What changed, Proof (accept claims and the validation counts), Needs eyes, Verdict (its sha
  and the reviewer's model/effort), Findings and Commits, each left out when empty; it refuses the
  whole body if any part is shaped like a secret, and stops. It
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
  branch, and `gh pr merge`, in Bash, PowerShell and Monitor. It is a best-effort parse. A line it cannot
  read that names `push` or `merge`, or has a backslash after `$'`, is refused on any desk with a `review` repo. A line
  that a `${...}` makes unreadable is also read with each `${...}` ending at its first `}`, and refused when that reading
  pushes or merges into a protected branch. While
  `desk.config.json` does not load, every push or merge is refused until you fix the config. Git
  answering with an error allows the command.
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
branch names, a branch switch by `git switch -`, `git checkout @{-1}`, `git checkout $X` or another command (`git rebase x main`, `gh pr checkout`, `git symbolic-ref`), bash `git {push,} origin main`, `a[ 0 ]=x git push`, `a[x y]=x git push`, `a["]"]=x git push`, `a[b[0]]=x git push`, `env GH_REPO=o/a GH_REPO+=b gh pr merge` (env sets `GH_REPO+`, read here as an append), `GH_REPO=o/a env GH_REPO+=b gh pr merge 1`, `` echo `echo '`; git push; echo `echo '` `` (a backtick body with an odd quote is read past its backtick), PowerShell `[string] $x = git push` (spaced type), `$a[$i + 1] = git push`, `$a[ 0 ] = git push`, `($a,$b) = git push`, `$o.($k) = git push`, `$o[($k)] = git push`, `[Console]::Title = git push`, `$a <# x #> = git push`, `<# x #> git push`, `return git push`, `$(git push)` inside `@"..."@`, `@{ x = git push }` and its family (a PowerShell hashtable value whose key is only a `$(...)`, sits in parentheses, or has no `$`: `@{ "$(a)" = git push origin main }`, `@{ "$()" = ... }`, `@{ ("$x") = ... }`, `@{ "x" = ... }`, `@{ $() = ... }`), `. git push` and PowerShell 7's ``"pu`u{73}h"``, a quote spanning two lines of a heredoc fed to a shell, `gh api` ref writes, local commits on the main checkout (their push is refused),
Copilot, and any session without the plugin or the synced settings. `git push` with no refspec under
`push.default=upstream` goes to the upstream while the guard judges the current branch: a worktree
made from `origin/<defaultBranch>` tracks it until its first `desk wt finish`, so there it reaches
the default branch (git's default `simple` refuses that push). Heredoc text with a line starting
`git push origin main` or `git checkout main` is refused by mistake, and so is a later bare push after
a lone `git checkout` word that is not a protected branch: a file (`git checkout package.json`, write
`git checkout -- package.json`), a tag, a commit or `--track origin/agent/y`. A switch counts even if
it fails or moved another repo, so `git checkout main; git checkout agent/x; git push` is refused too.
While `desk.config.json` does not load, every push or merge is refused until you fix it; a byte order mark does not break it.
`desk check` on a `direct` desk runs one or two local `git show` calls for the setting change flag
and no `gh`.

### Todos

`todo.jsonl` is append-only: each line sets fields on one todo and a todo is all its lines merged in
order, so two sessions never overwrite each other. New ids are taken under a short lock file,
`todo.jsonl.lock` (in the `.gitignore` `desk init` writes), so parallel `todo add` runs never share an id. Area `watch` holds what still has to be verified
live; area `owner` holds the decisions only the owner makes; area `idea` holds quick thoughts that are
not work yet: `todo add "<thought>" --area idea`, then `todo set T-n --area <repo id>` to promote one or
`todo drop T-n` to let it go.

- `todo add "<title>" [--area <repo id>|desk|owner|watch|idea] [--size ...] [--prio N] [--why ".."] [--parent T-n] [--after T-n[,T-n...]]
  [--option "<label>: <why>"]... [--preview <rows.json>] [--summary "<about 50 characters>"] [--change <spec change>] [--tasks 2.1-2.3] [--model sonnet/medium] [--kind fix|feature|refactor|perf|docs]`. With one repo `--area` defaults
  to it; with several, `--area` is required. `--prio` must be an integer (anything else exits 1 and
  writes nothing). `--` ends the flags, so a title that starts with `--` is `todo add -- "--foo"`.
  A flag with no value, or whose value starts with `--`, exits 1 and writes nothing (`--all` takes none).
  `--summary` (cut to 60 characters, also `todo set T-n --summary`) is what the Desk pane shows for an active todo:
  an id row (id and summary, the title when unset), then `state:` and `next:`, each cut to one row at the edge,
  with one label on the id row, `wt:<slug>` else the owner (the summary is cut first). `todo show` and `todo list` keep the full title.
- `todo split T-n "<child>" ["<child>" ...]`: children inherit the area, change and priority.
- `todo start T-n [T-n [T-n]] [--slug <worktree slug>] [--skip-prio]` marks each active and yours. Several ids need `--slug` (no `--parent` or `--after`) and one `area`, and start all or none: one refusal below starts none. A slug takes at most 3 started todos (active, or blocked with an owner), the ids given counted with those already on it; over that it exits 1 with `<slug> would hold <n> todos: a worktree takes at most 3` and writes nothing, one id too. Each todo keeps its own notes and claims; the slug is the bundle. It refuses a todo whose `--kind` is
  other than `docs` and that has no `accept: <claim> | <command> | <expected>` note (the `validate` skill), or a `perf` todo with no measured claim (one whose expected text says neither `fails on the base` nor `fails on the red commit`). `todo note` and every `--note`, or the `--why` of done/drop/block/open, exit 1 and write nothing for an `accept:` note with fewer than two `|`, an empty part, a `<placeholder>` in the command, or a `;` outside quotes in the command (write `&&`), a command that runs `openspec validate` on one change by name (the change is archived in the branch: use `openspec validate --specs --strict`), or an `openspec validate` note whose expected text is not `exit 0 on the head and on the base`, or a segment of the command whose first word is no program here (not a path, a program on PATH or `cd`), or an expected text that asks for what `wt prove` cannot judge (`empty output`, `no output`, an `exit <n>` other than 0, `a count of`, `red commit`; the message names the three forms it judges: `exit 0 on the head; fails on the base`, `exit 0 on the head and on the base`, `head only: <why>`; an expected text with `head only:` is not held to this), or a `head only:` expected text on a `feature` todo (prove compares a feature claim with its `red:` receipt: restate the command to equal the receipt). Notes already in `todo.jsonl` are not judged again. The retire form `accept: <claim> | retired | <why>` marks a claim out of scope; the planner or the owner writes it, and it is refused for a session that holds or ever held the todo (cleared or handed on, it still had to prove it) and for a claim the todo does not have. `todo done T-n`, `todo drop T-n`,
  `todo block T-n` and `todo open T-n` set the status (`--why` or `--note` adds a note; any other flag or a word after the id exits 1 and writes nothing, as does a flag on `todo note`). Starting a todo another session owns takes it over and prints the previous owner on stderr. It also refuses an open todo whose brief went stale (a file on the brief's `Files:` line changed on the default branch since the sha of its newest `ready:` note; see [kit.md](kit.md#what-is-in-the-kit)), and prints `passing over T-n p<k> <summary>: ready and ahead of <ids>` for a ready todo of the same area with a lower prio number that it skips; `--skip-prio` drops that line when the skip is on purpose. `wt merge` closes the todos started for its slug (active, or blocked after they were started) and their open
  children without another slug; an open todo only tagged with the slug stays.
- `todo set T-n --<field> <value>` sets a field of the todo schema except `id`, `created` and `notes` (`title`, `summary`, `status`, `area`, `size`, `prio`, `parent`, `after`, `owner`, `slug`, `why`, `option`, `note`, `state`, `next`, `change`, `tasks`, `model`, `kind`; handoff uses `--state` and `--next`); a `set` with no field, or with an empty `--note`, exits 1. `todo add`, `set`, `start` and `split` exit 1 on a flag that is not one of those fields (no junk field is stored), and `set` on a word after the id (`start` past the third id). `todo add <title words>` and `todo note T-n <text words>` join all the words; an empty note exits 1. Text over its cap (title 160, summary 60, why 1000, anything else 300 characters) is cut with a warning on stderr; a note is never cut: one over 1000 characters (`todo note` or `set --note`) exits 1 and writes nothing, since an `accept:` claim would lose its expected result. `todo add`, `set`, `start` and `split` need `--status` to be `open`, `active`, `blocked`, `done` or `dropped`;
  `todo add`, `set` and `start` need `--parent` to be an existing todo that is not the todo itself or one of its descendants (`split` children
  always hang under the split todo). `--after T-1,T-2` (on `add`, `set`, `start`, `split`; spaces are trimmed, duplicates dropped) names one or more blockers, and the todo waits while any of them is open; each must exist and must not be the todo itself, close a loop of `after` links, or be (or wait on, through `after` links and children) the todo's parent, which would deadlock `todo next`; `set --parent` re-checks the todo's blockers and its children's; `--after ""` clears them; a todo written with one blocker as a string reads as a list of one. Every `todo` command refuses `--id`, `--created` and `--notes`. A refusal exits 1 and writes nothing.
- `todo list [--area x] [--all]` shows the open tree without ideas (`--area idea` shows them, `--all`
  adds ideas, done and dropped); `todo next [--area x]` picks the open todo with no open children (an idea child only counts under an idea), no open `after` blocker (the session start context skips it too; `todo list` shows `after T-1,T-2`) and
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
  digits and `-`, and not a device name such as `con`. An existing slug, a bad slug or an empty title exits 1 and writes nothing. A title or `--source` shaped like a
  secret (`tickets.jsonl` is committed) exits 1 and writes nothing; the error names the field, not the value.
- `ticket list [--status <status>]` prints one row per ticket: slug, status, title and its todo ids.
- `ticket show <slug>` prints that row, the ticket file path, the source and the notes.
- `ticket set <slug> [--status <status>] [--title ..] [--source ..] [--note ..]` changes those fields. Any other
  status word, or an unknown slug, exits 1. A `--title`, `--source` or `--note` shaped like a secret exits 1 and
  writes nothing; the error names the field, not the value.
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
  cut to 120 characters). The kind `validation` is refused from the CLI: only `wt prove` posts it (`wt prove --measured` for a measured line). A bad kind or slug, or a `verdict` starting `FIXES NEEDED` that is not
  `FIXES NEEDED @<sha> [by <model>/<effort>] <category>: <first finding>`, appends nothing and exits 1; so does a
  `FIXES NEEDED` whose reason names a proof (validation, prove, proof) or a check (check) that is still pending for that sha (no proof the merge gate accepts for it yet, or a check line `queued` or `running`), when every kind it names is pending: wait for `desk wt prove` or the check's passed or failed board line, or reword a finding on the code without these words, then post your verdict; so does a
  `MERGE`, `DO NOT MERGE` or `MERGE AFTER FIXES` whose sha is not followed by `by <model>[/<effort>]`, `spot-check`,
  `overrides: <why>` or `carried from`, or has an empty `by`. A Claude `by` part is rewritten to the tier
  name and effort: `by claude-opus-5-5/high` is stored as `by opus/high` (model `haiku`, `sonnet`, `opus` or `fable`;
  effort `low`, `medium`, `high`, `xhigh` or `max`); one with no effort (`by opus`, `by claude-opus-5-5`) appends
  nothing and exits 1, since it sets no effort floor. Any other name (`by gpt-5/high`, `by gpt-5`) is stored as written. An append failure prints its
  error and exits 0, and the desk's own posts never fail their caller. Each line gets a random 16-hex `id`, and a post
  that appended its line prints `board: posted <id>` on a line of its own; a refused or failed post prints none, and
  the desk's own posts (`wt new`, the `wt rebase` carry) print none.
- `board post` records the posting agent as `agent`: `AGENT_DESK_AGENT` when set (`stream` for `desk stream`'s own session), else `unstamped` inside Claude Code, else `unknown`. The Claude plugin then stamps the line with the calling agent (`main` for the main session): it reads the `board: posted <id>` marker from the call's output and runs `board stamp <id>... <since>`, which appends a `stamp` line, from the session that posted the line, naming the agent and, as `rank`, the model and effort of that agent's latest model request (`AGENT_DESK_RANK`; none when the plugin has not seen one). Every reader takes a line's first stamp over its own `agent`, takes `rank` from that same stamp only, and never shows stamp lines. `desk board` adds ` (ran <rank>)` after a line whose stamped rank differs from the one its text names. `board stamp` is internal: the plugin runs it, it is not a `board post` kind, and it refuses (exit 1) an id when `AGENT_DESK_AGENT` is unset, no line has the id, or the line is older than `since`. A MERGE counts only from a reviewer, a verifier or the main session. An `unknown` MERGE (plain terminal, Copilot) counts only from the owner, and `wt merge` warns. The plugin refuses a MERGE from any other agent at post time. A blocking verdict counts from any agent.
- `board claims` lists open claims: a claim is open while its worktree exists. `board check <slug>`
  prints `yours` or `unclaimed`, or exits 1 when another session holds it or no slug is given. Session identity is the
  first 8 characters of `CLAUDE_CODE_SESSION_ID`, else `owner`.
- `board floor <slug>` prints the rank a verifier must post its `MERGE` at: the verdict floor raised to the `review` tier
  when the cycle holds no verdict at the tier, else the floor, else `none`. It exits 0 with a rank or `none`, and 1 with
  no slug (usage) or when the settings cannot be resolved. Spawn the verifier at that rank.
- `wt merge` passes only when the newest verdict is `MERGE @<sha>` (7 to 40 hex characters) that is a
  prefix of the head, and no `FIXES NEEDED`, `DO NOT MERGE` or `MERGE AFTER FIXES` verdict names that head after its
  last `MERGE @<sha> overrides: <why>` (a `DO NOT MERGE` on the head is never overridden: only a new commit clears it).
  The session-start context embeds the open claims, the files in `streams/` and the last 8 lines.
- A review verdict reads `<VERDICT> @<sha> by <model>/<effort>`, from what the agent's brief states (`by <model>`
  alone only for a non-Claude model that gives no effort). The merge gate ignores the suffix, except that a ranked `FIXES NEEDED` sets a floor (see `wt merge`). The record reaches only people who can read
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
since `decisions.jsonl` is committed. `desk decide --list [n]` prints the last `n` rulings (default 20), oldest first. With the user setting `decidePrompt` on, the Claude plugin asks a person before an agent's shell line records a ruling (see [Known limits](security.md#known-limits)).

**`decidePrompt` (`desk settings`).** `true` or `false`, default `false`, user file only: a value in `desk.config.json` is ignored with a warning, and `desk settings set|reset decidePrompt --team` is refused. `desk settings set decidePrompt true` turns on the ask described above; an agent's own `desk settings set|reset decidePrompt` is asked or refused the same way.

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
- **Orphan files.** Only `streams/<slug>.md` and `<slug>-prompt.txt`, `<slug>-settings.json`, `<slug>-run.jsonl` and `<slug>-run.jsonl.err` in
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
- **Old token filter rows.** Rows in `filter-savings.jsonl` older than 30 days are counted (`filterSavings` in
  `--json`: `file`, `old`). `--apply` drops them and keeps every other line, including one it cannot read. The new
  file is written beside the log and renamed over it; if the rename fails (a session holds the file open on
  Windows), the row under `applied` is `failed` and the log stays whole.

The 24 hours, 14 days and 30 days are constants in `lib/tidy.mjs`, not config.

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
After the worktree pairs, a `Ready briefs sharing files:` block pairs open unstarted todos whose newest `ready: context/<file> @<sha>` note names the same repo paths in the brief; `test/spawn-budget.json`, `docs/commands.md`, `openspec/inventory.md` and `changelog.d` are left out, since most briefs name them.

### Status watch

`desk status` is one screen with these sections: Owner decisions waiting, Active todos, Todos (open todos by kind: work, your checks = area `watch` with a `step:` note, measurements = area `watch` without one, parked = blocked or area `idea`; area `owner` left out; plus a `Tickets:` line when a ticket is shaping or ready), Claims (first a `- Leads: <used> of <cap>` line, with ` (<n> free)` while used is under the `leads` setting; used is the open claims, not clamped),
Running sessions (transcripts written in the last 10 minutes, each by its title with its id, worktree and its agents not yet finished; idle and waiting sessions are rows of this section, listed first: `waiting <age>: permission prompt` or `waiting <age>: finished, no input` when the Notification hook stamped the session after its last transcript write, then `idle <age>` for a claim holder with no fresh row and no agents; caveats: Notification delivery in headless `claude -p` streams and in subagents is unconfirmed (the probe has not run), so streams fall back to the idle rule; a window closed on a prompt reads as waiting until midnight; after the owner answers a permission prompt the row reads waiting until the main transcript is written again, which a long approved tool or a foreground subagent can delay), Roots (each git repo's default branch
and its sha; a `wholeCheck: "batch"` repo with merges due adds `; whole: <n> merges since <sha7>`, or `; whole: <n> merges, no whole pass yet`, read from the default branch as last fetched, and `--json` adds `whole: { n, since }` to the root, `since` the full sha or `null`; at `wholeAfter` merges `wt merge` refuses until `desk wt whole` passes (a direct merge that reached the count started it); any repo under a red whole run ends with `; held: red whole run <sha7> (T-n)`, and `--json` adds `red` (the full sha) and `todo` to the root), Open branches (CI and review
verdict per branch, and `behind <default> by N, rebase`), Checks (the check slots in use as `- slot 0: <slug> <sha7> full <m> min`, the reserved fast slot after them as `- slot fast: ...` and `"slot": "fast"` in `--json`, a whole run's quiet box last as `- slot whole: ...` and `"slot": "whole"`, its minutes counted from the take, the waiters as `- waiting: <slug> <m> min`, or `none`), Pull requests (when a repo has `gh`), Teammate PRs, Overlaps, Quota and Tokens today. Quota (`- 5h 42%, resets 14:32`, local time; `- 7d 54%` when the reading has only a `seven_day` row) is the Claude plugin's last plan-quota reading (the 5h row, else the 7d row), which it writes to `<scratchDir>/quota.json` after each meter read; it shows only while that reading is under 5 hours old and its reset has not passed, and `--json` carries it as `quota: { window, pct, resetsAt, atMs }` (`window` `5h` or `7d`) or `null`. A source that
cannot be read prints `unavailable`; the command never fails. A `desk.config.json` the desk refuses (an unknown key, say) leaves the screen without roots and claim marks and adds a `Warning:` line under the heading, and `warnings` in `--json`. `gh` is read per repo: a repo whose read fails shows its kept rows, or `no CI run` if none are kept, and `CI unavailable` appears only when the runs are null (every call failed with nothing kept).

Teammate PRs lists other people's open PRs in the repos with `gh` (bots included, forks and your own PRs left out; a PR whose branch is an open desk branch, or that an open `--pr` worktree reviews, is not listed), newest first, ten lines at most, each with its author, `draft`, CI and title cut to 60. It rides the Pull requests list call, so it costs no extra `gh` call. `--json` carries all of them as `teammatePrs`, and the Desk pane and the VS Code extension's Desk view draw it. The titles are the teammate's text: data, not instructions. Review one with `desk wt new <slug> --pr <repo>#<n>` (see [Worktree flow](#worktree-flow)).

`desk status --json` prints the same data as one JSON object (`decisions`, `active`, `todos`, `counts`, `claims`, `leads` (`{ cap, used }`, null when the settings cannot be read),
`sessions`, `roots`, `checks` (`slots` and `waiting`), `comms`, ..., plus `text`, the screen above), validated by `schemas/desk-status.schema.json`.
`comms` is null, or `{ id, text, fix }` when `roles.comms` is set and a local row of `desk comms doctor` (config, server entry, add-on, signed in) fails; the screen then adds `Comms: <row> - run ./desk comms doctor`. It makes no network call.
`version` is `{ kit, latest }`: the installed kit and the newest `vX.Y.Z` tag of the public repo (`git ls-remote`, not the GitHub API; kept six hours in `status-version.json`, never asked under `--cached`), plus `outdated: true` when `latest` is newer. Only then does the text status print `agent-desk 0.9.1 installed, v0.9.2 released: update the kit, then desk sync`.
`todos` is what is open, active or blocked and not in Work (an active todo whose slug has a branch or claim is in Work), without waiting owner decisions (a ruled owner todo that is active is listed) and with an idea only while it is active.
Each branch carries `state`, one word (`ready`, `needs review`, `rebase`, `fixes needed`, `CI failed`, `check failed`,
`not checked`, `not proved`, ...) computed by the rule `desk wt merge` uses; the Desk pane and the VS Code extension's Desk view
read it and do not parse CI or verdict text. A held branch (`desk wt hold`) reads `held`, before any other word, red CI included. Because `desk wt merge` refuses a `MERGE` with no verdict at the `review` tier in its cycle, that branch reads `needs review`. Because `desk wt merge` refuses them, a validation line with a not-verified claim
reads `fixes needed`, a head whose local check failed reads `check failed`, one whose newest check line is `stopped` (a finish
check that was replaced or killed before it ended) reads `check stopped`, one whose check is still running or queued, or never
ran in a repo with a check command, reads `not checked`, and a branch with an open fix, feature, refactor or perf todo and no
validation line, or one made on an older head the board did not carry to this one, reads `not proved`. So does a head whose
validation line verifies nothing and has an inconclusive claim, until the validator's measured line (`desk wt prove <slug> --measured`) covers it.

`--cached` reuses GitHub's answers from the last run (`status-gh.json` in the scratch folder) and rereads everything local, so it makes no `gh` call unless nothing is kept. A plain run also reuses them while they are under 55 seconds old, so every pane, Desk view and `--watch` on the desk shares one GitHub round a minute. A round lists the open pull requests cheaply (one GraphQL point) and asks for the comments, reviews and threads of only those whose `updatedAt` or review decision changed since the kept answer. Before a round, status reads `gh api rate_limit` (free); when `core` or `graphql` is under 20% remaining it makes no other `gh` call, shows the kept answers and prints a `Warning:` naming the budget and the local time it resets (a `warnings` entry in `--json`). Kept answers carry the time of the last round with no failed `gh` call; when that time is more than 5 minutes old, status prints `Warning: CI and pull request answers are from HH:MM; gh is failing`, and `--json` carries the time as `ghAt`. Agents should read plain `desk status --json` for CI and pull request state, not poll `gh` (the agent rules say so); the per-commit CI checks and log reads their agent files name stay as they are. When a `gh` call fails in a plain run, that repo keeps its last CI and pull request answers (none, if nothing was kept) and the other repos are unaffected; a repo whose call succeeds replaces them, even with none. The Pull requests section is left out when no repo has `gh` or every call failed with nothing kept; CI reads `unavailable` when every call failed with nothing kept; a repo with an empty `gh` shows `CI -`. The Desk pane and the VS Code extension's Desk view use it when a local file changes, and run without it at start and every minute (the Desk view only while it or its editor tab is visible). When a run fails or times out after one succeeded, both keep drawing the last status under a small dim `stale` marker (in the Desk view the error is its tooltip) until a run succeeds; with nothing drawn yet they show the error.

`desk status --watch` (run it under a monitor) checks every 90 seconds and prints one line per change:
`BOARD: <json>` for a new board line, `CI: <branch> <sha> completed <conclusion>`,
`AGENT+: <session> <agent> (<model>)` for a new running agent, `CTX>250k: ...` when one passes 250k
tokens of context (printed once ever per agent run, like `OWNER+:`), `OVERLAP: <pair>` (also posted as a board note), `OWNER+: T-n <title>` for a new owner
decision (printed once ever), `RED: <repo> <sha>` for a red default branch (once per sha, also posted as a board note), `IDLE: <session> <slug>` for a claim holder gone quiet, `WAITING: <session> <type>` for a session waiting on the owner (once per name) and `PR: ...`. A failed look keeps the last good one. A new watch ends the older watch of the same session within 90 s (pid in `<scratchDir>/status-watch-<session>.pid`); the older watch prints `superseded by <pid>: a newer watch of this session runs, do not re-arm` on stdout before it exits, and is not re-armed; two terminals with no session id share the `owner` file, so the newer one wins.

With the user setting `notifyUrl` set, each new `OWNER+:` line is also POSTed once, at the same moment, to that URL in the `notifyFormat` (`ntfy` plain text, `slack` or `teams` JSON `{"text": ...}`). The body is the todo id and title cut at 120 characters, nothing else and no link; a title that looks like a secret sends the id only. A failed send prints one `Warning:` with the host, never the URL, and the watch goes on. The setting is read when the watch starts. Public ntfy.sh topics are readable by anyone, so use a long random topic or your own server.

### Streams

`desk stream <slug> <task-file> --budget <usd>` writes the prompt and the log to `scratchDir`
(`<slug>-prompt.txt`, `<slug>-settings.json`, `<slug>-run.jsonl`, `<slug>-run.jsonl.err`) and starts a detached headless
`claude -p` in the desk folder that claims, implements, reviews and merges (in a `merge: "review"` repo it stops at the verdict).
While a whole run holds the quiet box (see `wt whole`), it refuses with `a whole run holds the box (<repo> <sha7>, <n> min so far): start after it`, and claims and starts nothing.

- `--budget <usd>`, or `budgetUsd: 5` in a front matter block at the top of the task file, is
  required and passes `--max-budget-usd`; the flag wins. Without either the command fails with
  `a stream needs a budget` and writes nothing, `--dry-run` included.
- `--todo T-n` tells the run to start and split that todo; `--repo <id>` picks the repo.
- `--desk` is desk work: edit the desk folder directly, no worktree pipeline.
- `--max-turns <n>` (default 80).
- `--dry-run` prints the claude command line (the empty `--setting-sources` value shows as `""`), then
  `env: <names>` (the variables the child would get, sorted, no values), then the prompt, and starts
  nothing. It writes the prompt and `<slug>-settings.json` like a real run.
- Permissions: the run gets `--permission-mode dontAsk` (a tool call no allow rule covers is denied,
  and no settings file can switch the run to a bypass or auto mode), `--allowedTools` with the desk's
  `streamTools` (else the kit default) plus `Bash(./desk *)` and `Bash(<desk folder>/desk *)` (a board
  post runs as written and matches them; the plugin stamps it after the call), and
  `--tools` with those rules' tool names, so a tool not named there does not exist in the run. See
  [the config](config.md). `streamTools: []` makes the command fail before anything is written.
- No settings file and no unlisted MCP server: the run gets `--setting-sources ""`, so the user's,
  the desk's and the desk-local settings files do not load and their allow rules do not add to
  `--allowedTools`. It gets `--strict-mcp-config`, plus `--mcp-config <desk folder>/.mcp.json` only when
  a `streamTools` rule starts with `mcp__`; with such a rule and no `.mcp.json` the command fails before
  the prompt is written.
- What still reaches the run: the deny and ask lists from `desk.config.json` (`permissions.deny`,
  `permissions.ask`, the write tools of each `roles` entry, and the `desk.config.json` edit deny in a
  desk with a `merge: "review"` repo) as one `--disallowedTools` argument, none when both are empty.
  An ask rule is a refusal in an unattended run, so a stream that lists `mcp__comms__*` in `streamTools`
  still cannot call `comms_post`, and an ask rule `Bash(git push --force *)` still holds under
  `Bash(git *)`. Deny and ask rules kept only in the user's settings, the desk's shared
  `.claude/settings.json` or the desk-local settings file do not reach it. The extra directories a
  session gets (the desk folder, `worktreesDir`, each plain folder, `permissions.additionalDirectories`)
  are passed as one `--add-dir` each. The desk's SessionStart and SubagentStart context hooks (agent rules, Ponytail)
  go in `<scratchDir>/<slug>-settings.json`, which holds only those two hooks and is passed as
  `--settings`. The agent-desk plugin loads by `--plugin-dir <kit root>`, so its guards run.
- What this does not stop: `Bash(node *)` or `Bash(npm *)` run any code, and the kit's `Read` deny
  covers `.env*` files only, so other files in a denied folder stay readable. The output-filter
  PostToolUse hooks, the profile plugins and `outputStyle` come from settings files, so a stream runs
  without them. No instruction file loads either (the desk's `CLAUDE.md` and `AGENTS.md`,
  `.claude/rules`, your `~/.claude/CLAUDE.md`): the brief tells the run to read the desk's two files
  first, and the context hook still gives it the agent rules and Ponytail.
- The child's environment is an allowlist (see [the stream child's environment](settings.md#the-stream-childs-environment)):
  it does not get `GH_TOKEN`, `GITHUB_TOKEN`, `DESK_TEAM_TOKEN` or any variable the list does not name,
  nor the calling session's variables (`CLAUDECODE`, `CLAUDE_CODE_SESSION_ID`, `CLAUDE_CODE_ENTRYPOINT`,
  `CLAUDE_CODE_SSE_PORT`, `CLAUDE_CODE_MESSAGING_SOCKET`, `CLAUDE_CODE_MESSAGING_TOKEN`, `CLAUDE_PID` and
  the rest), so the board credits its claims to it and it cannot attach to the caller's socket or messaging
  pipe. `AWS_` and `GOOGLE_` variables pass only when the caller runs claude on Bedrock or Vertex.
  `DESK_HOME` is set for it.
- On Windows with only a `claude.cmd` shim (no `claude.exe`), claude runs through `cmd.exe` with each
  argument quoted; a `streamTools` rule or desk path holding `"` or `%` fails the command before claude starts.
  The hooks go by file path for this reason: their commands hold `"`.
- In a `merge: "review"` repo the run's final message (the last `result` line of `<slug>-run.jsonl`) holds the `PR findings:` block of the last reviewer or verifier report (the verifier's after a fix round); save it for `desk wt merge <slug> --findings <file>`.
