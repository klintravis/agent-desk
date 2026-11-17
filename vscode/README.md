# Agent Desk for VS Code

The desk's status and owner decisions in the sidebar, for people who run a desk without Claude. No AI: the extension runs the desk's own CLI and shows what it prints.

One **Desk** view in the activity bar that mirrors the Claude plugin's Desk pane, from `desk status --json`: one page, no tabs, in the pane's colours. It refreshes within seconds when `todo.jsonl`, `board.jsonl` or `decisions.jsonl` changes (a file watcher, then one settled `--cached` run that reuses GitHub's last answers; runs are spaced by the last run's duration, and a status identical to the last one redraws nothing), and with a fresh GitHub round at start and every minute while the view is visible (and once when it is shown after a minute hidden).

## The view

In order: the trunk line (CI of each repo's default branch), the kit version, any `Warning:` lines, the attention line (`Needs you` with `2 decisions waiting`, `1 fixes needed`; red trunk CI, unknown trunk CI and PRs asking for changes count, a ready branch does not; `All clear` otherwise), then

- **Decisions**: each waiting decision with its full context and its options as buttons (the recommended one primary, each with its why). **Other** opens a field for your own words on demand. A press records the ruling in place with `desk decide`; a ruling that holds a secret, or starts with `-`, is refused. A decision with a `preview` draws its rows as checkboxes (all checked) and option 1 becomes `Confirm (k of n)`, disabled at zero, which records `desk decide T-n --rows <ids> --pick 1`; the other options and **Other** work as before.
- **Branches**: grouped Needs action, Ready to merge, In progress; one row per branch or claim with its todos and state pills (including its pull request and a review's verdict), most urgent first; a review asking for changes puts the branch in Needs action. A branch with a GitHub pull request has an **Open PR** button and every row a **Copy** button for its slug; both are plain buttons, reachable by keyboard.
- **Teammate PRs** (folded, only when the status has teammate PRs): other people's open pull requests, in their CI tone.
- **Sessions** (folded): running sessions by title with their agent count.
- **Agents**: per running session, the tree of its agents with description, type, model/effort, running or finished, and tokens. Finished agents are hidden unless an agent below them still runs; a `+N finished` button on an agent's row shows its finished ones, and stays on for the session. It runs only while the section is open on a visible page (the view or the editor tab), and refreshes when a session's subagents folder changes, at most every 2 seconds (more when `desk tokens` is slow).
- **Todos** (folded, header `Todos work N · your checks M · measurements X · parked K`): what is open and not on a branch, by area, the first 8 of each and `+N more`, each with its `state:` and `next:`.
- **Tokens** (folded): today's tokens, Overlaps and Roots.

The extension activates on startup (`onStartupFinished`) and a **status bar item** (`◆ 2 · ✕ 1`: decisions waiting, red items; `Desk ✓` when none, with an accessible label that spells the counts out) shows from then on; click it to focus the view. A busy bar shows on the view while it refreshes (VS Code's own progress). The activity-bar badge (decisions plus red items) only appears once the view has been opened.

**Agent Desk: Set Up Desk** (command palette, outside a desk) asks for a profile (`developer` or `research`), the optional comms add-on and its folder, or its URL and channel name, then runs `desk init` and `desk sync` in the first workspace folder; it refuses a folder that already holds a `desk.config.json`. The comms server ships with the comms add-on fold (T-443) and is not in the kit yet. Init runs `npm install`, so it can take a few minutes.

**Agent Desk: Decide** (command palette) focuses the view on its Decisions; **Refresh** is in the view's title bar.

**Agent Desk: Open Desk in Editor** (the arrow in the view's title bar, or the command palette inside a desk) opens the same page in an editor tab, wide enough for the tables; running it again brings that tab forward. The tab and the sidebar view get the same updates from the same runs, and either one being visible keeps the agent graph and the minute round fresh. The activity-bar badge stays on the sidebar view.

## Settings page

**Agent Desk: Open Settings** (the gear in the view's title bar, or the command palette inside a desk) opens the desk's settings from `desk settings --json` in an editor tab; running it again brings that tab forward. It shows each setting's value, where the value comes from (`personal`, `team`, `kit` or `unset`) and its floor, in three sections: Tasks, Leads and merge, Cache and compaction. A select or number field writes on change; **Reset** removes the value from the chosen scope. Writes go through the `desk settings` CLI, which checks the value again.

- **Personal** writes your user file (`AGENT_DESK_SETTINGS`). If that variable is empty there is no personal file, Personal is disabled and nothing is chosen until you pick Team.
- **Team** writes `desk.config.json`, and the cache keys write the desk's `.claude/settings.json`. Both are committed and shared with everyone on the repo. The first Team write in a tab asks you to confirm in a dialog; later Team writes in that tab do not ask again. Closing the tab resets that. A personal-only setting (`decidePrompt`, in Leads and merge) is never written to the team files: in Team its control and **Reset** are disabled, with a "personal only" note.
- After a Team write, or a Personal write to a cache key, a **Run desk sync** button appears and stays until a sync succeeds.
- `Warning:` lines from the desk are listed under the scope buttons.
- The page refreshes when `desk.config.json`, the desk's `.claude/settings.json` or the user file changes, including edits made outside VS Code. Changing the workspace folders closes the tab.

## Check by hand

- Open Settings twice: one tab, brought forward.
- A Personal write changes the value and shows `personal` as its source.
- A Personal write to a cache key offers **Run desk sync**.
- A Team write asks to confirm once, then offers **Run desk sync**; a second Team write in the same tab does not ask.
- Edit a settings file outside VS Code: the open tab refreshes.
- Change the workspace folders: the tab closes.
- On Windows, arrow keys on a focused, closed select change its value.

## Needs

- A trusted workspace with the desk folder as a root (a folder with `desk.config.json`). The generated `.code-workspace` lists it first.
- The desk's kit installed: `<desk>/node_modules/agent-desk/bin/desk.mjs` (`npm install` in the desk folder).
- `node` 20 or newer on PATH, `gh` for CI state, as for the CLI.

## Install

Download `agent-desk-vX.Y.Z.vsix` from the [GitHub release](https://github.com/klintravis/agent-desk/releases), then run `code --install-extension agent-desk-vX.Y.Z.vsix`.

## Register the harnesses

The vsix bundles the kit (`kit/`, made by `bundle.mjs` on `vsce package`). The setting `agentDesk.harnesses`
(`claude`, `copilot`; user scope) says what to register. It runs on activation and when the setting or the desk folder
changes, once per extension version; **Agent Desk: Register Harnesses** forces it.

- `claude`: `claude plugin marketplace add <bundled kit>` and `plugin install agent-desk@agent-desk --scope user`; new Claude sessions pick it up. An `agent-desk` marketplace from another source is left alone, with a warning. Needs `claude` on PATH; on Windows that must be the native `claude.exe`, since an npm `claude.cmd` cannot be run from the extension.
- `copilot`: writes `.github/agents` and `.github/skills` in the open desk (the kit's `desk sync` writer).
- A desk's pinned kit (`node_modules/agent-desk`) wins over the bundled one. Unticking a harness uninstalls nothing. The `npm install` path still works.

## Try it from a checkout

Run `node bundle.mjs` in `vscode/` first: it copies the kit the harness registration needs into `vscode/kit/`, and refuses a tree where a shipped file differs from HEAD. Then either run it in a dev window:

```
code --extensionDevelopmentPath=<checkout>/vscode <desk folder>
```

or package and install it:

```
cd vscode
npx @vscode/vsce package
code --install-extension agent-desk-<version>.vsix
```

## More

The CLI and hosts: [commands](https://github.com/klintravis/agent-desk/blob/main/docs/commands.md), [hosts](https://github.com/klintravis/agent-desk/blob/main/docs/hosts.md).
