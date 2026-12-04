[agent-desk](../README.md) / Hosts

# Hosts

## Claude Code and GitHub Copilot

`desk sync` writes the Copilot form of the kit's skills and agents into the desk folder's `.github/`
folder. Open the desk folder, or the generated `.code-workspace`, in VS Code.

The VS Code extension can write the same Copilot files: the setting `agentDesk.harnesses` (user setting, `claude`
and/or `copilot`) is the extension's own choice, separate from `harnesses` in `desk.config.json` that `desk sync` reads.
With `copilot` ticked, the extension runs `desk sync`'s Copilot writer once per extension version in the open desk.

| Feature | Claude Code | GitHub Copilot (VS Code) |
|---|---|---|
| Desk instructions | `CLAUDE.md` (imports `AGENTS.md`) | `AGENTS.md` |
| Skills (kickoff, handoff, orchestrate, ponytail, ...) | plugin | `.github/skills/<name>/` (copied by `desk sync`) |
| Agents (implementer, frontend, reviewer, lens-reviewer, pr-reviewer, structure-reviewer, validator, verifier, archiver, scribe, proposer, ci-triage, lead) | plugin | `.github/agents/<name>.agent.md`. `model` comes from [`copilotModels`](config.md) by alias, and the picker's model applies when the alias has no entry; `effort` becomes `reasoning-effort`; tools map to Copilot's `read`, `search`, `edit`, `execute`, `web`, `agent`. |
| Ponytail and `agent-rules.md` at session and subagent start (agents that write no code, `reviewer`, `lens-reviewer`, `pr-reviewer`, `validator`, `verifier`, `structure-reviewer`, `ci-triage`, `scribe`, `archiver` and `Explore`, get the rules only), plus the board at session start | `SessionStart`/`SubagentStart` hooks in `.claude/settings.local.json` | the same hooks: Copilot reads `.claude/settings.json` and `settings.local.json` |
| `desk` CLI: todos, board, status, worktrees, merge gate, decide | yes | yes |
| Desk pane, owner-decisions band, `/desk`, `/decide` | yes (mod) | no (the `decide` skill walks the decisions) |
| Auto-compaction prune, cache warm-hold | yes (mod) | no |
| Verdict stamp (the gate counts a MERGE only from a reviewer, verifier or the main session) | yes (mod) | no: an unstamped MERGE counts as the owner's, and `board post` takes it only at a terminal |
| Edit guard (refuses `sed -i` and heredoc edits) | yes (mod) | no |
| Suite guard (denies a whole-suite test run outside `desk wt check`) | yes (mod) | no |
| Spawn tier guard (denies an `agent-desk:` spawn below its type's lowest `desk settings` row) | yes (mod) | no |
| Review rebase guard (denies a reviewer, lens-reviewer, validator or structure-reviewer spawn whose prompt names one worktree that is behind its base) | yes (mod) | no |
| Review wait guard (denies `desk wt merge` while a reviewer, lens-reviewer, verifier, validator or structure-reviewer descendant of the calling loop that belongs to that merge is pending, running or waiting: one under the lead of a slug the merge names, one under no lead, or one under a lead whose description is not `Lead <slug> T-n`; any of them unless the whole command is the desk launcher (in Bash and Monitor also in double quotes), `wt merge`, plain slugs and at most one trailing `--repo <id>`, or `wt merge --ready [--skip <slug>[,<slug>...]] [--repo <id>]`, where a slug's reviewer holds it unless that slug is skipped and the denial names the `--skip` to run; any other flag, a single quote, a quoted slug, `$` or a pipe holds every merge) | yes (mod) | no |
| `desk tokens`, running sessions in `desk status` | yes (reads Claude transcripts) | yes (reads Copilot session records) |
| `desk stream` (headless runs) | yes (`claude -p`) | no |
| [User settings](settings.md#user-settings): model and effort, `floor` | applied by `orchestrate` at spawn | advisory: Claude aliases are not Copilot model ids (map them with [`copilotModels`](config.md)) and no per-call effort is documented. `.github/agents` never changes with the user file. |
| [User settings](settings.md#user-settings): `cache` | written to `.claude/settings.local.json` | no effect |

The pane, warm-hold, prune, the edit guard and streams are Claude-only; the token report reads Copilot sessions too.

**One hook source.** Copilot runs hooks from every source it finds and does not deduplicate them,
so the context hooks live only in `.claude/settings.local.json`. Each hook command is a plain
`node "<path>" <Event>`, because Copilot runs the same `command` under bash and PowerShell. The
script reads either harness's payload (Claude's, or Copilot's PascalCase event with snake_case
fields), finds the desk from the payload's `cwd`, and prints `{}` outside a desk.

**Same-named skills.** `desk sync` replaces `.github/skills/<name>/` and
`.github/agents/<name>.agent.md` for every kit skill and agent name. Give your own skills and agents
in the desk other names. In Claude Code the kit's skills come from the plugin, so they are
namespaced (`agent-desk:handoff`); the `.github/skills` copies keep the plain name (`handoff`) and are
read by Copilot only.

**Pruned copies.** `desk sync` lists every file it copies into `.github/skills/` and `.github/agents/`
(with a content hash) in `.github/agent-desk-manifest.json`; commit it with the copies. When a later kit
no longer ships a skill or agent, sync removes its listed files (`copilot removed <path>`) and the skill
folder once it is empty. It never touches a `.github` file the manifest does not list, outside the kit's own current skill and
agent names (those copies are still replaced as before), so your own skills and agents stay. A stale
copy you edited is kept with a `warn` line, with the rest of its skill folder, and is yours from then on. With
no manifest yet (the first sync after upgrading) nothing is removed; copies an older kit left behind
need deleting by hand.

The edit guard refuses `sed -i`, heredoc and `python -c` or `node -e` file edits inside a desk, one
command segment at a time, so quoted text such as a commit message never triggers it. The mod runs it in
Claude Code on the Bash, PowerShell and Monitor tools. `scripts/edit-guard.mjs` is the same check as a standalone
`PreToolUse` hook script (matcher `Bash|PowerShell|Monitor`), if you wire it into another harness yourself. Both
do nothing outside a desk. The script looks for the desk from the hook input's `cwd` and then from its own folder,
so a worktree outside the desk is guarded when the script starts in the desk.

The hook scripts (`scripts/edit-guard.mjs`, `scripts/merge-guard.mjs`) answer in three ways. An allow is exit 0
with no output. A deny is exit 0 with the deny JSON on stdout. An error inside `scripts/merge-guard.mjs` is exit 1
with an empty stdout and one stderr line, `agent-desk merge-guard: <error>`. Neither exits 2, which Claude Code
reads as a block. Map the three answers when you wire a script into another harness.

### VS Code settings

- **The desk folder must be a workspace root.** VS Code finds `.github/skills`, `.github/agents` and
  `.claude/settings*.json` only in the root folders of the workspace. The generated
  `.code-workspace` lists the desk first.
- **Plumbing hidden.** `desk sync` and `desk workspace` add `files.exclude` entries to the desk folder's
  `.vscode/settings.json` for `desk`, `node_modules`, `package.json`, `package-lock.json`,
  `.github`, `.claude` (so `.claude/settings.json` goes with it; set `".claude": false` to show it again), `.gitignore`, and `*.code-workspace`. Your other keys and excludes
  stay, and an exclude you set to `false` shows the file again. It is the desk folder's file, not the
  `.code-workspace`, so the repos keep their `package.json` visible. `.vscode/` is in the `.gitignore`
  `desk init` writes; add it to an older desk's by hand, from a terminal (VS Code now hides `.gitignore`).
- `chat.useCustomizationsInParentRepositories`: turn it on when the desk folder sits inside another
  git repo, so VS Code reads the customizations from the folder you opened and not only the repo
  root.
- `chat.useClaudeHooks`: the older Local harness reads the `.claude/settings*.json` hooks only with
  this on. The Copilot harness reads them by default.
- `github.copilot.chat.skillTool.enabled`: turn it on so agents can load the `.github/skills`.
- Claude-only, with no Copilot equivalent: the Desk pane and band, `/desk`,
  auto-compaction prune, warm-hold, the edit guard, `desk tokens`, running sessions in
  `desk status`, and `desk stream`. The mod's `/decide` is Claude-only too, but `desk sync` copies
  the `decide` skill to `.github/skills`: where AskUserQuestion is not available it prints the
  options and asks for a free answer.

