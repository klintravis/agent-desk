# Agent Desk for VS Code

The desk's status and owner decisions in the sidebar, for people who run a desk without Claude. No AI: the extension runs the desk's own CLI and shows what it prints.

<!-- T-523: screenshots go here (demo data). -->

## Features

One **Desk** view in the activity bar that mirrors the Claude plugin's Desk pane, from `desk status --json`: one page, no tabs, in the pane's colours. The view and the editor tab keep their page while hidden, so they do not reload when shown again, and a ruling you record leaves the page at once, before the next status run. It refreshes within seconds when `todo.jsonl`, `board.jsonl` or `decisions.jsonl` changes (a file watcher, then one settled `--cached` run that reuses GitHub's last answers; runs are spaced by the last run's duration, and a status identical to the last one redraws nothing), and with a fresh GitHub round at start and every minute while the view is visible (and once when it is shown after a minute hidden).

### The Desk view

In order: the trunk line (CI of each repo's default branch), the kit version, any `Warning:` lines, the attention line (`Needs you` with `2 decisions waiting`, `1 fixes needed`; red trunk CI, unknown trunk CI and PRs asking for changes count, a ready branch does not; `All clear` otherwise), then

- **Decisions**: each waiting decision with its full context and its options as buttons (the recommended one primary, each with its why). **Other** opens a field for your own words on demand. A press records the ruling in place with `desk decide`; a ruling that holds a secret, or starts with `-`, is refused. A decision with a `preview` draws its rows as checkboxes (all checked) and option 1 becomes `Confirm (k of n)`, disabled at zero, which records `desk decide T-n --rows <ids> --pick 1`; the other options and **Other** work as before.
- **Branches**: grouped Needs action, Ready to merge, In progress; one row per branch or claim with its todos and state pills (including its pull request and a review's verdict), most urgent first; a review asking for changes puts the branch in Needs action. A branch with a GitHub pull request has an **Open PR** button and every row a **Copy** button for its slug; both are plain buttons, reachable by keyboard.
- **Checks** (only while a check slot is held; open at first, a collapse is kept): one row per held slot with its label and minutes, the step, `<n> tests · <m> failed`, a progress bar when the run has an expected time, and the first failure.
- **Teammate PRs** (folded, only when the status has teammate PRs): other people's open pull requests, in their CI tone.
- **Sessions** (folded): running sessions by title with their agent count.
- **Agents**: per running session, the tree of its agents with description, type, model/effort, running or finished, and tokens. Finished agents are hidden unless an agent below them still runs; a `+N finished` button on an agent's row shows its finished ones, and stays on for the session. It runs only while the section is open on a visible page (the view or the editor tab), and refreshes when a session's subagents folder changes, at most every 2 seconds (more when `desk tokens` is slow).
- **Todos** (folded, header `Todos work N · your checks M · measurements X · parked K`): what is open and not on a branch, by area, the first 8 of each and `+N more`, each with its `state:` and `next:`.
- **Tokens** (folded): today's tokens, Overlaps and Roots.

The extension activates on startup (`onStartupFinished`) and a **status bar item** (`◆ 2 · ✕ 1`: decisions waiting, red items; `Desk ✓` when none, with an accessible label that spells the counts out) shows from then on; click it to focus the view. A busy bar shows on the view while it refreshes (VS Code's own progress). The activity-bar badge (decisions plus red items) only appears once the view has been opened.

**Agent Desk: Set Up Desk** (command palette, outside a desk) asks for a profile (`developer` or `research`), the optional comms add-on and its folder, or its URL and channel name, then runs `desk init` and `desk sync` in the first workspace folder; it refuses a folder that already holds a `desk.config.json`. Init runs `npm install`, so it can take a few minutes.

**Agent Desk: Decide** (command palette) focuses the view on its Decisions; **Refresh** is in the view's title bar.

**Agent Desk: Open Desk in Editor** (the arrow in the view's title bar, or the command palette inside a desk) opens the same page in an editor tab, wide enough for the tables; running it again brings that tab forward. The tab and the sidebar view get the same updates from the same runs, and either one being visible keeps the agent graph and the minute round fresh. The activity-bar badge stays on the sidebar view.

### Settings page

**Agent Desk: Open Settings** (the gear in the view's title bar, or the command palette inside a desk) opens the desk's settings from `desk settings --json` in an editor tab; running it again brings that tab forward. It shows each setting's value, where the value comes from (`personal`, `team`, `kit` or `unset`) and its floor, in four sections: Models, Pipeline, Desk and Cache, plus Notifications (when the kit lists it) and Other for a setting the desk lists in none of them. A nav at the top jumps to a section. Each setting has a help line under its name, and a floor shows under the control it limits. In Models each task is one row, with its model and effort side by side; the rows sit in stage groups (Plan, Build, Review, Small jobs) that start collapsed and open when you change a task in them. **Changed only** hides every setting still at its kit default. Notifications shows the owner-ping URL as `set` or `not set`, never the URL itself: **Set...** asks for it in a masked VS Code input box, **Clear** removes it, **Send test** pings it and shows the result, and a select picks the format. Desk holds the desk's own keys: `checkTimeout`, `checkSlots` and `outputStyle` are team only (in Personal they are locked, with a "team only" note; `outputStyle` is a text input of at most 40 characters that cannot start with `-`), and `harnesses`, `worktreesDir`, `scratchDir`, `profile` and `kitVersion` are shown read-only, with no control. A select, number or text field writes on change; **Reset** removes the value from the chosen scope. Writes go through the `desk settings` CLI, which checks the value again.

- **Personal** writes your user file (`AGENT_DESK_SETTINGS`). If that variable is empty there is no personal file, Personal is disabled and nothing is chosen until you pick Team.
- **Team** writes `desk.config.json`, and the cache keys write the desk's `.claude/settings.json`. Both are committed and shared with everyone on the repo. The first Team write in a tab asks you to confirm in a dialog; later Team writes in that tab do not ask again. Closing the tab resets that. A personal-only setting (`decidePrompt`, `notifyFormat`) is never written to the team files: in Team its control and **Reset** are disabled, with a "personal only" note.
- After a Team write, or a Personal write to a cache key, a **Run desk sync** button appears and stays until a sync succeeds.
- `Warning:` lines from the desk are listed under the scope buttons.
- The page refreshes when `desk.config.json`, the desk's `.claude/settings.json` or the user file changes, including edits made outside VS Code. Changing the workspace folders closes the tab.

<!-- T-753: the team channel section goes here once it lands. -->

## Requirements

- VS Code 1.90 or newer (`engines.vscode` is `^1.90.0`).
- `node` 20 or newer on PATH, and `git`.
- Claude Code and/or GitHub Copilot, for the harnesses the extension registers.
- `gh` is optional: it gives the CI state and the pull requests.
- A comms service is optional: it is only for the team channel.
- A trusted workspace with the desk folder as a root (a folder with `desk.config.json`). The generated `.code-workspace` lists it first.
- A kit to run: the desk's pinned kit (`<desk>/node_modules/agent-desk/bin/desk.mjs`, from `npm install` in the desk folder), else the one bundled in the extension.

## Install and first desk

Download `agent-desk-vX.Y.Z.vsix` from the [GitHub release](https://github.com/klintravis/agent-desk/releases), then run `code --install-extension agent-desk-vX.Y.Z.vsix`.

Outside a desk, **Agent Desk: Set Up Desk** makes the first one (see Features).

### Register the harnesses

The vsix bundles the kit (`kit/`, made by `bundle.mjs` on `vsce package`). The setting `agentDesk.harnesses`
(`claude`, `copilot`; user scope) says what to register. It runs on activation and when the setting or the desk folder
changes, once per extension version; **Agent Desk: Register Harnesses** forces it.

- `claude`: `claude plugin marketplace add <bundled kit>` and `plugin install agent-desk@agent-desk --scope user`; new Claude sessions pick it up. An `agent-desk` marketplace from another source is left alone, with a warning. Needs `claude` on PATH; on Windows that must be the native `claude.exe`, since an npm `claude.cmd` cannot be run from the extension.
- `copilot`: writes `.github/agents` and `.github/skills` in the open desk (the kit's `desk sync` writer).
- A desk's pinned kit (`node_modules/agent-desk`) wins over the bundled one. Unticking a harness uninstalls nothing. The `npm install` path still works.

## Commands

| Command | Title | What it does |
| --- | --- | --- |
| `agentDesk.refresh` | Agent Desk: Refresh | Reloads the Desk view (also in the view's title bar). |
| `agentDesk.decide` | Agent Desk: Decide | Focuses the view on its Decisions. |
| `agentDesk.openInEditor` | Agent Desk: Open Desk in Editor | Opens the same page in an editor tab. |
| `agentDesk.openSettings` | Agent Desk: Open Settings | Opens the desk's settings in an editor tab. |
| `agentDesk.register` | Agent Desk: Register Harnesses | Registers the harnesses now, even if it already ran for this version. |
| `agentDesk.setup` | Agent Desk: Set Up Desk | Starts a desk in the first workspace folder (outside a desk). |

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `agentDesk.harnesses` | `[]` | Which harnesses the extension registers: `claude`, `copilot`. User scope. |

## Privacy and data

- The extension makes no AI call. It runs the desk's own CLI (`desk.mjs` from the desk's pinned kit, else the one bundled in the extension) and, for harness registration, `claude`, and shows what they print. The CLI commands the extension runs reach the network: `desk status` asks GitHub through `gh` (CI state, pull requests) and checks for a new kit release with `git ls-remote` to github.com (at most every 6 hours); `desk init` runs `npm install`, and `desk sync` runs `npm ci` in the comms add-on folder when its packages are missing. CLI commands you run yourself, such as `desk wt`, also fetch from and push to each repo's `origin`.
- It opens only `https://github.com/` links (the **Open PR** button) and refuses any other URL.
- This extension stores no secret. The team channel is a separate extension, Agent Comms (`addons/comms/extension`): it signs in at the comms service's identity provider in your browser, keeps the refresh token in VS Code SecretStorage and the access token only in memory, and sends requests to the service URL you set in `agentComms.url` and to the identity provider that service names (sign-in and token refresh).

## License and changelog

PolyForm-Noncommercial-1.0.0. Release notes are on the [GitHub releases](https://github.com/klintravis/agent-desk/releases) page.

## More

The CLI and hosts: [commands](https://github.com/klintravis/agent-desk/blob/main/docs/commands.md), [hosts](https://github.com/klintravis/agent-desk/blob/main/docs/hosts.md).

## For developers

### Check by hand

- Open Settings twice: one tab, brought forward.
- A Personal write changes the value and shows `personal` as its source.
- A Personal write to a cache key offers **Run desk sync**.
- A Team write asks to confirm once, then offers **Run desk sync**; a second Team write in the same tab does not ask.
- Edit a settings file outside VS Code: the open tab refreshes.
- Change the workspace folders: the tab closes.
- On Windows, arrow keys on a focused, closed select change its value.

### Try it from a checkout

Run it in a dev window. The extension uses the checkout it runs from as its bundled kit, so there is no `node bundle.mjs` step and the window runs what you have edited:

```
code --extensionDevelopmentPath=<checkout>/vscode <desk folder>
```

To package it, run `node bundle.mjs` in `vscode/` first (`vsce package` does this through `vscode:prepublish`): it copies the kit the harness registration needs into `vscode/kit/`, and refuses a tree where a shipped file differs from HEAD. Then package and install:

```
cd vscode
npx @vscode/vsce package
code --install-extension agent-desk-<version>.vsix
```
