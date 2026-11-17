<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/readme/banner-dark.svg">
    <img src="docs/readme/banner-light.svg" alt="agent-desk: one desk for parallel coding-agent sessions" width="100%">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/klintravis/agent-desk/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/klintravis/agent-desk"></a>
  <img alt="Node 20 or later" src="https://img.shields.io/badge/node-%3E%3D20-339933">
  <a href="LICENSE"><img alt="License: PolyForm Noncommercial 1.0.0" src="https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-blue"></a>
</p>

agent-desk runs many coding-agent sessions over many repos and folders without them stepping on each
other. A desk is a plain folder next to your repos. It holds the state every session reads at start:
**todos** (`todo.jsonl`), **tickets** (`tickets.jsonl`), **a claim board** (`board.jsonl`: who holds which worktree, CI results,
review verdicts) and **rulings** (`decisions.jsonl`: the owner's decisions, appended by `desk decide`).

Every change happens in its own git worktree. Merges go through a gate: CI green and a review verdict
`MERGE @<head sha>` on the board. The same skills, agents and session context are set up for
**Claude Code** and **GitHub Copilot** from one source.

Security: how to report a vulnerability is in [SECURITY.md](SECURITY.md); the threat model, what leaves your machine and the known limits are in [docs/security.md](docs/security.md).

It ships in two parts that share one version number:

- **`desk` CLI**: Node 20+, no dependencies. Status, todos, the board, worktrees, streams, init and
  sync. `desk sync` also writes the session and subagent context hook, which Claude Code and
  Copilot both read; it also lists the checkout's own skills and its spec workflow phases.
- **Claude Code plugin**: skills, agents and a mod (the Desk pane, the owner-decisions band, `/desk`
  and `/decide`, the session meters and more). The full list is in [The kit](docs/kit.md).

## How it works

```mermaid
flowchart LR
  T["todo"] --> W["desk wt new<br/>own worktree"]
  W --> A["lead and agents<br/>implement"]
  A --> F["desk wt finish<br/>push, CI"]
  F --> R["review posts<br/>MERGE @sha on the board"]
  R --> M["desk wt merge<br/>CI green, fast-forward"]
```

## What you get

| | |
|---|---|
| **Parallel leads** | The `lead` agent takes one started todo through the pipeline with nested agents to a MERGE verdict and stops there; the main session merges the wave with `desk wt merge --ready`. `desk stream` runs the same pipeline headless and merges its own branch. |
| **Merge gate** | `desk wt merge` needs green CI and a `MERGE @<head sha>` verdict on the board. It fast-forwards only, or opens a PR in a `merge: "review"` repo. |
| **Desk pane** | Sessions, todos, owner decisions and meters in one view, in Claude Code and in the VS Code extension. `/desk` opens it. |
| **Owner decisions** | Choices only you make wait as todos with options and a reason. `/decide` or `desk decide` records each answer as a ruling. |
| **Token meter** | `desk tokens` shows the last 24 hours' use. In a session the meters show plan quota, context fullness and cache hit rate. |

<!-- TODO(T-515): real screenshots of the Desk pane and the VS Code Desk view, light and dark, demo data only -->

## Quickstart

1. Install and create a desk. The tag below is the current release.

   ```sh
   mkdir desk && cd desk
   npx github:klintravis/agent-desk#v0.15.0 init --repo app=../app --repo api=../api --repo notes=../notes
   ```

   Review `desk.config.json`: install, build and check commands per repo (filled from each repo's
   manifest), and `gh` where CI lives on GitHub. `desk` below is the desk's shim: `./desk` in bash,
   `<desk>/desk` elsewhere (PowerShell and cmd: the node form in [Install](docs/install.md#cli)).

2. Sync, add a todo and start a worktree.

   ```sh
   desk sync
   desk todo add "first piece of work" --area app
   desk wt new first --repo app        # worktree ../worktrees/app-first on agent/first
   ```

3. Work, then finish, review and merge.

   ```sh
   desk wt finish first                # diff guard, push, then the repo check while waiting for CI
   # a reviewer or verifier posts "MERGE @<head sha> by <model>/<effort>" after a clean review
   desk wt merge first                 # push to origin, ff-only merge, todos closed, worktree removed
                                       # (merge: "review": opens a PR; re-run after a person merges)
   desk status
   ```

For the Claude Code plugin:

```text
/plugin marketplace add klintravis/agent-desk#v0.15.0
/plugin install agent-desk@agent-desk
```

Requirements, the shim, PowerShell and cmd, and the VS Code extension are in [Install](docs/install.md).
`desk init` writes the config, the shim and the agent files; see [Init and sync](docs/init.md).

## Docs

- [How we use it](docs/how-we-use-it.md): three sessions (planner, developer, monitor), how to set them up, the commands we run.
- [Install](docs/install.md): requirements, the CLI and its shim, PowerShell and cmd, the plugin, the VS Code extension.
- [Commands](docs/commands.md): every `desk` command and flag, the worktree flow, merge policy, todos, board, owner decisions, tidy, tokens, status watch, streams.
- [Init and sync](docs/init.md): what `desk init` and `desk sync` write and keep.
- [Session features](docs/session-features.md): secret redaction, session meters, cold-cache guard, warm-hold, auto-compaction prune, the Desk pane.
- [Settings](docs/settings.md): user settings and environment variables.
- [Config](docs/config.md): `desk.config.json`, many repos, local repos and plain folders.
- [The kit](docs/kit.md): what ships (skills, agents, mod) and how behaviour is specified.
- [MCP contract](docs/mcp-contract.md): the tracker, wiki and comms tools (comms signs people in through your identity provider, with no shared tokens), and how to build and test an adapter.
- [Hosts](docs/hosts.md): Claude Code, GitHub Copilot, VS Code settings.
- [Security](docs/security.md): what the kit protects, what leaves your machine, hardening, and what is still open.
- [Upgrade and releases](docs/upgrade.md): versioning, upgrading a desk, releasing.

## License

PolyForm Noncommercial 1.0.0 (noncommercial use only). See [LICENSE](LICENSE). The vendored Ponytail skills keep their own `LICENSE` and
`UPSTREAM.md`. Mod code ported from other MIT mods is listed, with its copyright, in
[THIRD-PARTY.md](THIRD-PARTY.md).
