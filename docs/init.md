[agent-desk](../README.md) / Init and sync

# Init and sync

What `desk init` does:
- A path that holds `.git` becomes a git repo: `gh` comes from the `origin` URL (GitHub only) and
  `defaultBranch` from `origin/HEAD`, else the checked-out branch, else `main`. Any other folder
  becomes a plain folder. `--repo <id>` without `=<path>` means the desk folder itself; a missing path
  or an id that is not lowercase letters, digits and dashes is an error.
- A git repo's `install`, `build` and `check` are guessed from the first manifest at its root
  (`package.json`, `pyproject.toml`, `go.mod`, `Cargo.toml`, `.sln`/`.csproj`, gradle, `Makefile`), empty
  when none. Init only reads files and never runs them; a kept `desk.config.json` is untouched.
- It writes these files: `desk.config.json`, `AGENTS.md`, `CLAUDE.md` (which imports `AGENTS.md`),
  `agent-rules.md`, empty `todo.jsonl`, `board.jsonl` and `decisions.jsonl`, `.gitignore`,
  `<desk>.code-workspace`, the `desk` shim and `package.json`, which pins the kit (an
  existing `package.json` gets the devDependency added). Then it runs `npm install`. A desk with a role
  then runs `desk sync` and prints a `kit` line naming the pinned kit and the build it ran; a sync that throws only warns, one that fails a step exits 1 as `desk sync` would, and either way the closing line keeps its `./desk sync` hint.
- It never overwrites the content of an existing file it wrote (the files above and `package.json`),
  with these exceptions: the `folders` list of the `.code-workspace` file (its settings stay) is
  refreshed on every run, and `init` and `sync` rewrite a `desk` that carries
  the `written by desk sync` marker. A file or folder of that name without the marker is left alone
  with a warning, and the command exits 1. An existing `.gitignore` is kept as it is, with a `warn` line
  naming the lines of the desk's own it lacks (so `git add .` does not commit `board.jsonl` or `findings.jsonl`). A repeated
  `--repo` id, `--harness` with no value and a `--harness` entry other than `claude` or `copilot` are errors before anything is written.
- `--profile developer|research` (default `developer`) and `--with comms` set `profile`, `addons` and `services` in
  the new config (always written: `developer`, `[]`, `{}` by default). `--with comms` adds
  `services.comms` as a folder at `--comms-root <path>` (default `../comms`) or, with `--comms-url <url>` and `--comms-channel <name>` (both required together), an http
  backend; the flags need `--with comms` and exclude each other. A value outside those lists is an error before
  anything is written; a repeated `--with` counts once. The comms server ships with the comms add-on fold (T-443) and is not in the kit yet. The new `.gitignore` holds `.mcp.json`, which `desk sync` generates (init's own sync writes it when a role is set).
- Every line the CLI writes to `todo.jsonl`, `board.jsonl` and `decisions.jsonl` carries `"v": 1`.
  The JSON Schemas of these files and of `desk.config.json` are in the kit's `schemas/`; `desk check`
  prints a warning per line that breaks them (at most 5 per file) and the readers skip a line they
  cannot parse.

`desk sync` then writes each harness's files:

- **Claude**: `.claude/settings.local.json` in the desk, in every git repo checkout and in every
  open worktree. The file sets `DESK_HOME`, the readable directories, and the `SessionStart` and
  `SubagentStart` context hooks. It also denies the GitHub MCP server (`deniedMcpServers`), so CI and
  PR reads go through the budget-guarded `desk status --json`.
  - In checkouts and worktrees it also carries the desk's own `.claude/settings.json`: its
    permissions, env, hooks and every other key (`autoMode`, `enabledPlugins`, cache TTLs, ...), since
    a session opened there never reads the desk's file. Give the desk's hook commands absolute paths.
    Object keys such as `enabledPlugins` merge with yours; the desk's value wins on other keys.
  - The hook command carries the desk and the checkout, so a worktree session finds the desk even
    when `env` is not applied. In a multi-root VS Code workspace only the checkout that holds the
    session answers, so Copilot gets the context once.
  - On a re-sync, your own keys, env vars, permission entries and hooks are kept. `allow`, `deny`,
    `ask` and `additionalDirectories` become the union of yours and the desk's.
  - An entry the desk wrote last time and no longer writes is removed: a permission entry, a hook,
    a key, an env var, or one entry of an object key (a plugin in `enabledPlugins`; yours stay). A
    matching entry of your own is removed with it. The record of what it wrote is
    `.claude/synced-permissions.json`: names, not your values, plus `commsScan`, the comms service URL
    a full sync last saw report a secret scan, which `desk wt new` and `desk status` read.
  - If the desk's `settings.json` is not plain JSON, no checkout is rewritten and `desk sync` exits 1,
    so a typo there cannot strip the guards from the worktrees.
  - Your hooks stay, including any that share a group with the desk's hook.
  - A file that is not plain JSON, such as one with JSONC comments, is left untouched with a
    warning, and `desk sync` exits 1. The same applies to the `.code-workspace` file, even when it
    is the only broken file.
  - The file is kept out of git through the clone's `info/exclude`. If the desk folder is a git
    repo of its own, the desk's `.gitignore` covers the file there.
- **Role servers** (only when `services` is set in `desk.config.json`): the desk folder's `.mcp.json`
  (`mcpServers`, claude harness) and `.vscode/mcp.json` (`servers`, copilot harness; entries get
  `"type": "stdio"` and `${VAR}` becomes `${env:VAR}`). `desk sync` owns the keys `tracker`, `wiki` and
  `comms`: it sets the configured ones and deletes the others; every other server and key stays. A pinned
  kit without `addons/comms/mcp/server.mjs` (a release from before the add-on shipped) gets no `comms` server:
  sync removes one it wrote before and warns once. For a folder comms server sync installs the add-on's
  dependencies once (`npm ci --omit=dev` in the kit's `addons/comms`) and only warns when npm fails. No
  file is created when no role is configured, one that did not change is not rewritten, and one that is
  not plain JSON is warned about and left alone (exit code unchanged). The settings files also list each
  role's read tools in `permissions.allow` and its write tools in `permissions.ask` only (in `allow` for
  a role whose entry holds `"writes": "allow"`), and, with
  `profile` set, `enabledPlugins` (`<profile>@agent-desk` on, the other profile's off). Without the
  three keys none of this is written, and a hand-written `.mcp.json` is never touched.
- **Copilot**: files in the desk folder only. Your repos stay untouched.
- `desk sync` records the installed kit's version as `kitVersion` in `desk.config.json`.

Desk folder lookup: `DESK_HOME` if set, else the nearest folder at or above the current directory
that holds `desk.config.json`. `desk init` ignores `DESK_HOME` and always uses the current folder.
