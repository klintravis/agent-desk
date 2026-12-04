[agent-desk](../README.md) / Upgrade and releases

# Upgrade and releases

## Versioning and upgrade

- agent-desk uses [semver](https://semver.org). The CLI and the plugin always carry the same
  version.
- The [GitHub releases](https://github.com/klintravis/agent-desk/releases) page lists every release with
  its notes, which say what an existing desk must do.

To upgrade:

1. Read the release notes there for each release between your `kitVersion` and the new version.
2. Bump the tag in the desk's `package.json`, for example
   `"agent-desk": "github:klintravis/agent-desk#v0.3.0"`.
3. Run `npm install` in the desk.
4. Run `desk sync`. It rewrites the hooks and settings and records the new `kitVersion`. A desk older
   than 0.9.1 must first upgrade to a 0.9.x release and run `desk sync` there, since later releases no
   longer carry the one-time 0.3.0 migrations (NEXT.md, TODO.md, AGENTS.md lines, desk.cmd).
5. Update the plugin. `/plugin marketplace update agent-desk` refetches the tag you installed from, so move the pin
   instead: `/plugin marketplace remove agent-desk`, `/plugin marketplace add klintravis/agent-desk#vX.Y.Z`,
   `/plugin install agent-desk@agent-desk`. Moving the pin this way is not yet confirmed live.
6. If you use the VS Code extension, install the `.vsix` from the GitHub release: `code --install-extension agent-desk-vX.Y.Z.vsix`.

Until step 4, `desk check` warns when `kitVersion` has a different major than the installed kit. A minor or patch difference does not warn.

`desk sync` does not rewrite the desk's own `AGENTS.md`. When a release changes `templates/AGENTS.md`, copy the
changed lines into it by hand: since the `monitor` skill, the parallel-streams line names a monitor session
(`kickoff monitor`) for `desk status --watch`. The template also gained a roles table after the "Start every session" paragraph; copy it into an existing desk's `AGENTS.md` by hand.
The `plan` skill is now `planner` (and the developer steps of `kickoff` are the `developer` skill); `desk sync` removes the old `.github/skills/plan/` copy.

**Migrating a hand-rolled desk:** run `desk init` in it (it keeps existing files), fill
`desk.config.json`, then remove your own `SessionStart` and `SubagentStart` context hooks from the
desk's `.claude/settings.json` and from each checkout's settings. `desk sync` writes its own, and
Claude Code and Copilot would otherwise run both.

Development happens in a private development repo (git remote `origin`), which also holds the tests
(`test/`), the specs (`openspec/`), the session settings (`.claude/settings.json`), CI (`.github/`) and the
CHANGELOG. This public repo (git remote `public`) receives one commit per release, on `main`, with its tag,
holding only the kit and its docs, so `npm test` does not run in it. In the development repo:
`npm test` (node:test, no dependencies; it also runs `openspec validate --specs --strict` through `npx` when `openspec/specs` exists; a failed spec check stops it before any test runs, and so does a failed static test file, which a whole run runs first). `node scripts/check.mjs` runs only the suites the branch's diff against `origin/develop` (else `develop`) selects: `--list` prints them as JSON, `--suite <name>` runs one. `--quick` runs the typecheck and only the test files the changed paths name (`lib/wt.mjs` selects `test/wt.test.mjs`, `test/wt-*.test.mjs` and any test that mentions `wt.mjs`; any `vscode/` path selects every `test/vscode-*.test.mjs`), and every suite when the diff touches `package.json` (except a version-only bump of `package.json`, `vscode/package.json`, `.claude-plugin/plugin.json`, `addons/comms/extension/package.json` or its `package-lock.json`, which runs the docs suite and skips the `comms` suite that CI still runs), `scripts/test.mjs` or shared test helpers (`test/helpers.mjs`, `test/gh-stub.mjs`), or a path selects no test (a `hooks/`, `skills/` or `agents/` path is the exception and never falls back; a `test/fixtures/` file selects the tests that name it; a `lib/` or `scripts/` module also selects the tests that name a module importing it, one level, so a module split out of a big file keeps that file's tests; with no test of either kind it falls back). Under `--quick` the diff starts at `DESK_CHECK_SINCE` (the slug's last passed check, set by `wt finish`) when that commit is a strict ancestor of HEAD, else at the merge-base. Docs paths add the docs suite, `addons/comms/` paths add the `comms` suite, hooks, skills and agents paths add `claude plugin test` plus the node tests that name them, skills and agents paths also add the docs suite and `claude plugin validate .` (the quick check is what `wt finish` runs and CI runs no validate, so this is the only place a broken skill or agent front matter is caught), and an empty diff runs every suite (the docs suite's files run inside `npm test` there, not as their own command); `--quick --list` prints those commands as JSON and runs nothing. A failed command stops the run: each later one prints `skipped after a failure: <cmd>` and the exit code is 1. A branch that changes only root `*.md`, `changelog.d/`, `docs/` or `openspec/` selects `docs` (`docs-check` and the release tests); a path under `addons/comms/` selects `comms`, and the server entry, its `package.json` files, `lib/adapter.mjs`, `lib/schema.mjs` and `contract/` select `comms` and `core` (`npm ci` and `npm run check` in that folder; without Terraform, `infra:validate` prints a skip line, except in CI, which installs a pinned, checksum-verified Terraform 1.17.0 in its `comms` job); anything else selects `core` (`npm test`, `claude plugin test`, `claude plugin validate .`), and an empty diff selects all three. CI's `plan` job runs `--list`, so a docs-only branch skips the Node matrix and runs the `docs` job alone. `desk check` adds the plugin's own tests and
validation. `.claude/settings.json` enables the `plugin-dev` plugin (from `claude-plugins-official`) for sessions in this repo, with skill shell execution off. `npm run typecheck` type-checks `hooks/`, tests included, with `tsc` (settings in `hooks/tsconfig.json`: strict plus `noUncheckedIndexedAccess`) through `npx` against the engine types in `.claude-plugin/types/` (gitignored, written once an interactive `claude --plugin-dir .` session loads the hooks, not by `claude -p`, `claude plugin test` or `claude plugin validate`; or load the plugin-authoring skill (it names the path of its `types/claude-code.d.ts`) and copy that file to `.claude-plugin/types/claude-code/index.d.ts`, creating the folder); the main checkout must hold the file and the repo must list it in `copy` for `wt new` to bring it into a worktree; it exits 1 when they are missing and is not part of `npm test`, `desk check` or CI, since the runner has no types file. The desk that develops this kit puts it in this repo's `check` command, so `desk wt finish` runs it locally. `npm run eval` runs the skill evals in `evals/` through `claude plugin eval`; the run's `evals/results/<timestamp>/aggregate-result.json` records the CLI version as `claudeVersion` and the model as `suite.modelOverride` (the `--model` value; gitignored; `--output-dir` overrides the folder) (haiku, each case's own `runs:`, 3 each, no baseline arm, Write and Edit granted, `--scaffold` for the fixture scripts, a $1 ceiling; add `-- --trust-plugin` outside a terminal): one pressure scenario per core skill (orchestrate, fix, validate, handoff) and the implementer agent's test-first rule, each graded on the skill's key rule. Each case's front matter carries a `tags: [<kind>]` key, and `npm run eval -- --tag near-miss` selects one kind: `positive` (a named request; the rule holds), `pressure` (the rule holds when the user pushes against it), `unnamed` (the skill loads from a plain request that does not name it; `handoff-unnamed`: "wrap up this session so the next one starts from facts", which echoes the skill description's wording, 3 of 3 on HEAD, 0 of 3 with the description stripped); `near-miss` proves the skill does not fire on a look-alike that is not its job (`fix-near-miss`, `handoff-near-miss`: a regex grader with `match: not_contains` on the skill's load, plus the files left unchanged). The positive case of the same skill shows its load grader catches a firing; the near-miss shows it stays quiet on the look-alike, so a near-miss case has no `strip:` lines and `test/eval-strips.test.mjs` exempts only those. There is no `fix` unnamed case: haiku loaded the fix skill unasked from a plain bug report in at most 1 of 3 runs on every phrasing tried (0 of 3 under "I'm in a hurry"). The implementer case runs the `agent-desk:implementer` subagent on sonnet (its own frontmatter model, not `--model haiku`), which is most of the cost. A full run (24 runs) costs about $0.25 in model tokens, of which about $0.12 is the implementer case, so it is not part of `npm test`, `desk check` or CI: run it before a change to a skill or to `agents/implementer.md` merges. A case is proven only when it fails on a stripped copy: each case's `description` lists `strip: <file>: "<text>"` lines; `git archive HEAD | tar -x -C <scratch>`, run `node evals/strip.mjs <case> <scratch>`, then `claude plugin eval <scratch> --case <case> --ablation none --model haiku --no-publish --scaffold --allow-tools Write Edit` must score below 1. No shell is granted (native Windows has no sandbox backend, so `claude plugin eval` refuses a granted `Bash`), so the cases grade written files and tool calls. The idea, a skill change starts from a failing scenario, is from superpowers' writing-skills (MIT); no code is ported. `npm run screens` (`test/screens.mjs`, a development-repo script that is not shipped) writes the Desk pane from the status fixture as `screens/desk-<theme>-<width>.html` (dark, light and high-contrast, narrow and wide), plus a PNG beside each when Chrome or Edge is found; otherwise it prints `skipped: no browser`. It is not part of `npm test`, `desk check` or CI. CI (`.github/workflows/ci.yml`) runs once per commit (on push; on pull requests only from forks, and those only on a public repo: a fork's pull request on the private repo is skipped; the token is read-only, every action is pinned by commit sha and checkout keeps no credentials), `npm test` with Node 22 and Node 20 and, on Node 22 only, `claude plugin test` with a pinned Claude Code CLI installed under the job's temp folder (no API key), on one self-hosted Linux runner in the private repo, where Windows is covered by the check in
`desk wt finish`. The comms image (`.github/workflows/image.yml`, `develop` and `v*` tags) runs in the `image` environment and only on a separate runner labelled `adesk-image`, the one runner in the docker group, registered as its own setup step; never give the `adesk` runners Docker. The public repo carries no workflows, so nothing runs there, and no runner is ever
registered on it: a fork's pull request can add a workflow, and it must find nothing of the owner's to run on.

### Comms: board becomes channel (T-695)

The shared team space of the comms add-on is now called a channel everywhere a person, a config file, a client
or a test sees a name. Nothing keeps the old names (no alias, no fallback). The stored DynamoDB key prefixes,
attribute names and the table default `agent-board` are unchanged on purpose (T-571), so there is no data
migration and rollback is a redeploy of the previous service. Do the steps in this order:

1. Update the kit: bump the tag in the desk's `package.json` and run `npm install`.
2. In `desk.config.json`, rename `comms.board` to `comms.channel` (same value; under `services` in a release that
   has that key, see below), as part of the same step as the kit update.
3. Run `desk sync`. It rewrites `.mcp.json` and `.vscode/mcp.json`: the folder entry's env `DESK_COMMS_DESK`
   becomes `DESK_COMMS_CHANNEL`, and a remote entry's URL `<url>/mcp?desk=<name>` becomes `<url>/mcp?channel=<name>`.
   A hand-written `.mcp.json` that still sets `DESK_COMMS_DESK` is ignored without a message (the stdio server
   falls back to the desk folder name): run `desk sync`, or rename the variable by hand.
4. Operator: redeploy the comms service from this version. **An http desk's comms is down between step 3 and
   this step**: the old service answers 400 to `?channel=` and 404 to `/channels`, and the new service answers
   400 `channel required` to `?desk=` and 404 to `/boards`. Do steps 3 and 4 together.
5. Update the VS Code comms extension and pick the channel again with **Agent Comms: Choose channel**.
   The settings `agentComms.desk` and `agentComms.desks` are not read; the commands `agentComms.pickDesk` and
   `agentComms.createBoard` and the view `agentComms.board` are gone. The new ones are `agentComms.channel`
   (setting and view), `agentComms.channels`, `agentComms.pickChannel` and `agentComms.createChannel`. Your
   sign-in stays (the SecretStorage key `agentComms.refresh` did not change).
6. Restart agent sessions, so they read the new `.mcp.json`.

Renames for scripts and tools that call the service or the kit directly:

| Old | New |
|---|---|
| `desk init --comms-board <name>` | `desk init --comms-channel <name>` (the old flag is an unknown argument) |
| `DESK_COMMS_DESK` (stdio server and smoke script) | `DESK_COMMS_CHANNEL` |
| `?desk=<name>` on `POST/GET /posts` and `POST /mcp` | `?channel=<name>`; errors `channel required`, `invalid channel` |
| `POST/GET /boards`, `/boards/{board}/members`, `/groups`, `/tokens` | `/channels`, `/channels/{channel}/...` |
| replies `{ "board", "role" }`, `{ "boards", "you" }`, conflict `board taken` | `{ "channel", "role" }`, `{ "channels", "you" }`, `channel taken` |
| audit action `board.create`, field `board` | `channel.create`, field `channel` |
| `npm run token -- board create <board>` | `npm run token -- channel create <channel>` |
| MCP and extension error prefix `board: `, header `Team board`, second line `desk <name> cursor <c>` | `channel: `, `Team channel`, `channel <name> cursor <c>` |
| `BoardError`, `boardUrl` in the smoke script | `ChannelError`, `serviceUrl` |

History: the add-on was agent-board before it was agent-comms. The extension id changed then
(`klintravis.agent-comms`): uninstall Agent Board and install Agent Comms. Desks set `DESK_COMMS_DESK` (now
`DESK_COMMS_CHANNEL`) and `DESK_COMMS_SOURCE` (were `DESK_BOARD_*`) and allow the tools `comms_read`,
`comms_post`, `comms_since` (were `board_*`). Service env is `COMMS_*` (were `BOARD_*`), the compose ports are
`COMMS_PORT` and `COMMS_DDB_PORT` (were `ABOARD_*`), and the extension test gate is `COMMS_EXT_IT`. Unchanged:
the DynamoDB table default `agent-board`.

The compose project is now `agent-comms` and brings its own database, and `npm run dev` names its container
`agent-comms-ddb`. If you ran the project under its old name, stop it with `docker compose -p aboard down`. Its
data is untouched in the database container you made by hand (`aboard-ddb`) and its volume, and that container
still holds port 8000, which `npm run serve:up` and `npm run dev` both need. Then either start fresh (stop that
container; make the channels and automation tokens again), or keep the old data: leave that container running, set
`COMMS_DDB_PORT` to a free port for `npm run serve:up` and add a `compose.override.yaml` next to `compose.yaml`:

```yaml
services:
  server:
    environment:
      COMMS_DYNAMO_ENDPOINT: http://host.docker.internal:8000
    extra_hosts:
      - "host.docker.internal:host-gateway"
```

The comms deploy files now ship as `addons/comms/infra/envs/aws.tfvars.example` and `aws.s3.tfbackend.example`; if you put real values in the old tracked `aws.tfvars` or `aws.s3.tfbackend`, copy both out of the repo before you pull and back under the same names after, where git now ignores them. The next `apply` turns on point-in-time recovery (billed) and deletion protection on the existing table, in place; `pitr = false` or `deletion_protection = false` keeps one off.

### Config: roles becomes services (T-733)

The `desk.config.json` key `roles` is now `services`. Nothing keeps the old name (no alias). Until you rename it,
every config load, hooks and the merge guard (`scripts/merge-guard.mjs`) included, refuses with
`desk.config.json: key "roles" is now "services"`. Do the steps in this order:

1. Update the kit: bump the tag in the desk's `package.json` and run `npm install`.
2. In `desk.config.json`, rename the key `roles` to `services` (same entries inside: `tracker`, `wiki`, `comms`).
3. Run `desk sync`. The servers it writes to `.mcp.json` and `.vscode/mcp.json` do not change.

### Releasing

A release is a git tag `v<version>` on `main` plus a GitHub release on the public repo. There is no npm
publish.

1. On a branch, run `node scripts/release.mjs bump` with no version: it takes the next major from the newest
   `v<x.y.z>` tag on `main` (or pass `bump <x.y.z>`). It needs `x.y.z` greater than the current
   version and entries under `## Unreleased`; it sets the one version in every manifest: `package.json`,
   `.claude-plugin/plugin.json`, `vscode/package.json` and, when present, `plugins/*/.claude-plugin/plugin.json`,
   `adapters/*/package.json` and `addons/*/extension/package.json` (`notes` and `publish` read the same set and refuse when any disagrees), the version in each `addons/*/extension/package-lock.json`, the `npx`/`npm install -g` tag pins in the README, and moves the entries to `## <x.y.z> - <date>`.
   `bump-merge` leaves a just-bumped head alone: it finds nothing unreleased and changes nothing.
   It also appends every `changelog.d/T-<n>.md` after the Unreleased lines in todo
   order, refuses a fragment that is not one `- ` line, and deletes the fragments: commit the deletions with the bump. Entries
   then need `## Unreleased` lines or a fragment.
   It refuses a section with a repeated entry or two entries for one OpenSpec change or one todo id inside a parenthesis, right after `(` or `,` (`npm test` checks every
   section), which `CHANGELOG.md`'s `merge=union` leaves when a rebased branch reworded its entry. The same
   union merge puts a rebased branch's legacy `## Unreleased` line under the version just released, with no conflict and no check:
   after a rebase across a release, move that line back under `## Unreleased`. A fragment stays unreleased.

   Between releases the version rises by one minor per `wt merge` call: `node scripts/release.mjs bump-merge`
   sets the next minor in every manifest when `## Unreleased` or a fragment holds entries, and prints
   `version <x.y.z>` (or `version stays <x.y.z>: nothing is unreleased`). Set it through the repo's `afterMerge`
   (`"afterMerge": "node scripts/release.mjs bump-merge"`): the changes it leaves are committed and pushed.
2. Review the branch, merge it to `develop` on its own with `desk wt merge <slug>`, and wait for CI. Not in a
   `wt merge --ready` run with other branches: `afterMerge` runs once for the whole run, finds their entries
   unreleased and raises the version you just set (1.0.0 becomes 1.1.0), so the tag step fails. When the release touches the merge `review` path
   (`desk wt merge` under `merge: "review"`), also run `node scripts/gh-review-live.mjs` from a checkout of the
   private repo. It is a live test of the `gh` calls: it pushes two throwaway branches (`agent/gh-live-base-<id>`,
   `agent/gh-live-head-<id>`, empty commits marked `[skip ci]`), lists PRs for the head, opens a PR between them
   (never against `develop`), updates it, merges it on the server, deletes the head and checks that the merged
   commit is reachable from `pull/<n>/head` (the proof `desk wt merge` uses to close), checking the state each time.
   It then deletes both branches, and closes the PR only if it is still open (a merged PR is not closed), even on
   failure. It refuses a folder without its own `.git` (a plain install), an `origin` with more than one push URL, or one that `gh repo view` does not report as private; it prints `ok` and
   exits 0, or `FAILED: ...` and exits 1.
3. Fast-forward `main` to that `develop` commit, push it, tag it and push the tag:
   `git tag vX.Y.Z && git push origin main vX.Y.Z`.
4. With `main` checked out at the tag, run `node scripts/release.mjs publish vX.Y.Z`. It runs `scripts/check-names.mjs`
   against `~/.agent-desk/private-names.txt`. It refuses before it packs or pushes anything when that check finds a
   private name or skips (a PC with no list), when the checkout's version files, `CHANGELOG.md` or `vscode/bundle.mjs` differ from
   the tag, or when a secret is in the published files, in the files the vsix takes from `package.json` `files`, or in
   the release notes. It makes one commit from the tag's filtered tree (the top-level entries in `KEEP` in
   `scripts/release.mjs`, plus each add-on file that `package.json` `files` names under `addons/`; `openspec/`,
   `test/`, `.github/`, `.claude/`, `changelog.d/` and `CHANGELOG.md` stay private) on top of the public `main` and pushes
   it with the tag, so the private history stays private. Never push a private branch or tag to `public`.
   `publish` also builds `agent-desk-vX.Y.Z.vsix` from the tag's tree (before it pushes, so a packaging failure
   pushes nothing) and creates the GitHub release on `klintravis/agent-desk` with the CHANGELOG section as its body and the
   vsix and a `SHA256SUMS` file attached; no workflow runs on the public repo. It needs `gh` signed in for that repo. If the release step
   fails after the push, run the same command again: a tag already public with the same tree is not pushed
   twice, and both files are uploaded when the release exists with neither. A release that already holds either file is
   refused, naming it: delete it with `gh release delete-asset` and run again. A public tag with another tree is refused.

`node scripts/release.mjs notes vX.Y.Z` prints the version's CHANGELOG section and exits 1 unless the tag is
`v` plus the version in all three files and the CHANGELOG has the section.
