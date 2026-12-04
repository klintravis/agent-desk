# Install

The README [quickstart](../README.md#quickstart) has the current release tag. The examples here write it as
`v<version>`; use the tag from the quickstart.

## Requirements

- Node 20 or later and `git`. On Windows, when the first `git.exe` on PATH is Git for Windows' `cmd\git.exe`
  wrapper, the desk swaps that PATH entry for `mingw64\bin` in its own process and its children, so each git call
  starts one process, not two. The swap also moves Git's other `mingw64\bin` tools (curl, openssl and more) up to
  the place `Git\cmd` held on PATH, for those processes only. Your shell's PATH is not changed. Claude looks for Git Bash relative to the first
  `git.exe` on PATH, so when `CLAUDE_CODE_GIT_BASH_PATH` is unset the desk also sets it to Git's `bin\bash.exe` for its
  children, such as the claude that `desk stream` starts.
- `gh`, logged in (`gh auth login`), for the CI wait, the merge gate, PR state in `desk status` and
  any repo with `gh` set.
- The `claude` CLI for `desk stream`, `desk check` (plugin tests) and the plugin.

## VS Code extension

The Agent Desk extension (`vscode/`, built as a `.vsix`) bundles the kit. The setting
`agentDesk.harnesses` (`claude`, `copilot`) says what it registers, once per extension version; **Agent Desk: Register
Harnesses** forces it. `claude` adds the bundled kit as the `agent-desk` marketplace and installs the plugin for your
user (needs `claude` on PATH); `copilot` writes `.github/agents` and `.github/skills` in the open desk. See
[vscode/README.md](../vscode/README.md).

## CLI

Each desk pins its own kit, the way husky or commitlint are pinned: `desk init` writes the
desk's `package.json` with the devDependency `"agent-desk": "github:klintravis/agent-desk#v<version>"`
and runs `npm install` (`--no-install` skips it). `npx` is only for that first init:

```sh
mkdir desk && cd desk
npx github:klintravis/agent-desk#v<version> init --repo app=../app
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
(`npm install -g github:klintravis/agent-desk#v<version>`) is optional and only puts a `desk` on your PATH that
finds the desk from the current folder. The hooks and the shim still use the pinned copy.

## Claude Code plugin

The repo is its own marketplace:

```text
/plugin marketplace add klintravis/agent-desk#v<version>
/plugin install agent-desk@agent-desk
```

The `#v<version>` pins the release tag, as in the npm install above. To check a downloaded `.vsix`, run
`sha256sum -c SHA256SUMS` with the `SHA256SUMS` file from the same release. In Windows PowerShell, which has no
`sha256sum`, run this in the folder that holds both files; it prints `True` when they match (`-eq` ignores case):

```powershell
(Get-FileHash agent-desk-v<version>.vsix -Algorithm SHA256).Hash -eq (Get-Content SHA256SUMS).Split(' ')[0]
```

The mod part (everything under `hooks/`) runs only when Claude Code's function hooks are on
(`CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1`). With them off the engine does not load it, so it does
nothing; the skills and agents still work. With them off the review gate refuses every MERGE
posted from Claude, because posts are not stamped. Outside a desk the mod runs only what does not depend on
a desk: auto-compaction prune, secret redaction and the session meters. No pane, warm-hold, edit
guard or context.
