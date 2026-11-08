# agent-desk

One desk for parallel coding-agent sessions over many repos and folders. A desk is a plain folder
next to your repos. It holds the shared state every session reads at start: **todos**
(`todo.jsonl`), **a claim board** (`board.jsonl`: who holds which worktree, CI results, review
verdicts) and **rulings** (`decisions.jsonl`: the owner's decisions, appended by `desk decide`).

Every change happens in its own git worktree. Merges go through a gate: CI green and a review
verdict `MERGE @<head sha>` on the board. The same skills, agents and session context are set up
for **Claude Code** and **GitHub Copilot** from one source.

It ships in two parts that share one version number:

- **`desk` CLI**: Node 20+, no dependencies. Status, todos, the board, worktrees, streams, init and
  sync. `desk sync` also writes the session and subagent context hook, which Claude Code and
  Copilot both read; it also lists the checkout's own skills and its spec workflow phases.
- **Claude Code plugin**: skills, agents and a mod (the Desk pane, the owner-decisions band, `/desk`
  and `/decide`, the session meters and more). The full list is in [The kit](docs/kit.md).

## Install

**Requirements.**

- Node 20 or later and `git`.
- `gh`, logged in (`gh auth login`), for the CI wait, the merge gate, PR state in `desk status` and
  any repo with `gh` set.
- The `claude` CLI for `desk stream`, `desk check` (plugin tests) and the plugin.

**VS Code extension.** The Agent Desk extension (`vscode/`, built as a `.vsix`) bundles the kit. The setting
`agentDesk.harnesses` (`claude`, `copilot`) says what it registers, once per extension version; **Agent Desk: Register
Harnesses** forces it. `claude` adds the bundled kit as the `agent-desk` marketplace and installs the plugin for your
user (needs `claude` on PATH); `copilot` writes `.github/agents` and `.github/skills` in the open desk. See
[vscode/README.md](vscode/README.md).

**CLI.** Each desk pins its own kit, the way husky or commitlint are pinned: `desk init` writes the
desk's `package.json` with the devDependency `"agent-desk": "github:klintravis/agent-desk#v<version>"`
and runs `npm install` (`--no-install` skips it). `npx` is only for that first init:

```sh
mkdir desk && cd desk
npx github:klintravis/agent-desk#v0.10.0 init --repo app=../app
./desk status            # from then on: the desk's shim (PowerShell and cmd: the node form below)
```

`desk init` and `desk sync` write a `desk` (sh) shim into the desk folder. The
shim runs the desk's pinned kit with `DESK_HOME` set, so `<desk>/desk ...` works from any folder,
worktrees included. Agents are told its path in their session context. There is no `desk.cmd`
(a machine's allow-listing can block it).

In PowerShell and cmd, run the kit directly with node (it selects the desk from any folder,
worktrees included, because `DESK_HOME` wins over the current folder), or use `./desk` in Git Bash:

```powershell
$env:DESK_HOME = 'C:\path\to\desk'; node 'C:\path\to\desk\node_modules\agent-desk\bin\desk.mjs' status
```

```bat
set "DESK_HOME=C:\path\to\desk" && node "C:\path\to\desk\node_modules\agent-desk\bin\desk.mjs" status
```

Either form leaves `DESK_HOME` set in that terminal, and it wins over the current folder; `Remove-Item Env:DESK_HOME` or `set DESK_HOME=` clears it.

This still needs `node` and the kit's scripts to be allowed to run; what is allowed is the machine
administrator's decision. Agents get the exact command for their desk in the session context.

Avoid `npx desk` outside the
desk folder, because it resolves the registry's unrelated `desk` package. The hooks and settings
`desk sync` writes call `node <desk>/node_modules/agent-desk/...`. Until that copy is installed, the
hooks and the shim call the kit that ran `desk sync`. A global install
(`npm install -g github:klintravis/agent-desk#v0.10.0`) is optional and only puts a `desk` on your PATH that
finds the desk from the current folder. The hooks and the shim still use the pinned copy.

**Claude Code plugin.** The repo is its own marketplace:

```text
/plugin marketplace add klintravis/agent-desk
/plugin install agent-desk@agent-desk
```

The mod part (everything under `hooks/`) runs only when Claude Code's function hooks are on
(`CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1`). With them off the engine does not load it, so it does
nothing; the skills and agents still work. Outside a desk the mod runs only what does not depend on
a desk: auto-compaction prune, secret redaction and the session meters. No pane, warm-hold, edit
guard or context.

## Quickstart

```sh
mkdir desk && cd desk
npx github:klintravis/agent-desk#v0.10.0 init --repo app=../app --repo api=../api --repo notes=../notes
# `desk` below is the desk's shim: ./desk (bash), <desk>/desk elsewhere (PowerShell or cmd: the node form above)
# review desk.config.json: install/build/check per repo (filled from each repo's manifest), gh where CI lives on GitHub
desk sync
desk todo add "first piece of work" --area app
desk wt new first --repo app        # worktree ../worktrees/app-first on agent/first
# ... work, commit ...
desk wt finish first                # diff guard, push, then the repo check while waiting for CI
desk board post verdict first "MERGE @<head sha>"   # after a clean review
desk wt merge first                 # push to origin, ff-only merge, todos closed, worktree removed
                                    # (merge: "review": opens a PR; re-run after a person merges)
desk status
```

`desk init` writes the config, the shim and the agent files; see [Init and sync](docs/init.md).

## Docs

- [Commands](docs/commands.md): every `desk` command and flag, the worktree flow, merge policy, todos, board, owner decisions, tidy, tokens, status watch, streams.
- [Init and sync](docs/init.md): what `desk init` and `desk sync` write and keep.
- [Session features](docs/session-features.md): secret redaction, session meters, cold-cache guard, warm-hold, auto-compaction prune, the Desk pane.
- [Settings](docs/settings.md): user settings and environment variables.
- [Config](docs/config.md): `desk.config.json`, many repos, local repos and plain folders.
- [The kit](docs/kit.md): what ships (skills, agents, mod) and how behaviour is specified.
- [MCP contract](docs/mcp-contract.md): the tracker, wiki and comms tools, and how to build and test an adapter.
- [Hosts](docs/hosts.md): Claude Code, GitHub Copilot, VS Code settings.
- [Upgrade and releases](docs/upgrade.md): versioning, upgrading a desk, releasing.

## License

PolyForm Noncommercial 1.0.0 (noncommercial use only). See [LICENSE](LICENSE). The vendored Ponytail skills keep their own `LICENSE` and
`UPSTREAM.md`. Mod code ported from other MIT mods is listed, with its copyright, in
[THIRD-PARTY.md](THIRD-PARTY.md).
