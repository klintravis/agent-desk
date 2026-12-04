[agent-desk](../README.md) / Session features

# Session features

## Secret redaction

Secrets (vendor key shapes, private keys, connection-string passwords, high-entropy tokens next to a
key's name), email addresses and public IP addresses are swapped for a stable placeholder such as
`[REDACTED-SECRET-1a2b3c4d]` (`[REDACTED-EMAIL-...]` and `[REDACTED-IP-...]` for addresses) in what you type, in tool results and (secrets only) in the context
blocks of the first message. Object keys in a tool's data count as well as values. The same value always gets the same placeholder, and a placeholder in a
tool call's input is swapped back for the real value, so `curl -H "Authorization: <placeholder>"`
still sends the key. The values live in the session's memory only. A key's name may carry a suffix such as `_BASE`, `_PROD` or `_V2` (also after `.` or `-`), and `Authorization: token <value>` counts as a name. A password may hold `#`, `$`, `!` or `@`, a bearer token `.` or `~`, a connection-string password `@`, and a hex token in a URL's username slot is hidden as well. So is a value beside `DB_PASS=` or `--pass=`, a key-shaped one beside `PASS=`, one after `--password` and a space, and every password of a multi-host URL, with the limits in the [release notes](https://github.com/klintravis/agent-desk/releases). A connection-string password that is already one placeholder stays as it is, so quoting a masked URL is not refused. Git SHAs, checksums, file paths,
names in code, Stripe and YouTube public ids (SHAs and ids unless a key's name sits beside them, code names unless `password`, `passwd` or `pwd` does), example, noreply and `.local` addresses, private,
loopback and documentation IP ranges, and a connection-string password that is one template
placeholder holding a bare name or dotted path and no default value (`${pass}`, `{{db.pass}}`) are kept; `<password>` is hidden like any password. A private key counts in PEM or PGP form. With no end marker it is hidden from its opening marker to the end of the text, so a file or tool result that merely quotes an opening marker loses what follows it; text before the marker is kept. A toast or a notice under the tool says how many
values were hidden; context blocks (CLAUDE.md and the like) are cut with no notice. There are no options; the defaults are secret-redactor's.

The vault is in memory only, so placeholders in a resumed transcript do not restore. Placeholders are
not swapped back in the input of `Agent`, `SendMessage`, `SubagentHandback` (a subagent's final report)
and `AskUserQuestion`, which carry your words to another model, nor of `WebSearch` and `WebFetch`, whose queries and URLs leave the machine: a URL
holding a public IP, an address or a long mixed-case id reaches `WebFetch` as a placeholder and fails,
so give such a fetch to a command instead. Redaction fails open: on an internal error the text goes through unchanged rather
than blocking a send. Notes a settings hook attaches to a tool result (its `context`) are not scrubbed, and are dropped when an errored result had a value hidden.

## Session meters

The mod keeps one status line under the prompt (the engine allows one per plugin), shared by
the meters and, in a desk, the warm-hold mode and the decision flag:
`ctx ▰▰▰▱▱▱▱▱ 42% · 5h ▰▰▱▱ 42% · warm auto · ⚑ 1`. The `warm` and `⚑` slots appear only in a desk
(`⚑ n` only while n owner decisions wait). The longer forms of each meter are rows of the Desk pane.

- **Plan quota.** Pane row `5h ▰▰▰▰▱▱▱▱▱▱ 42% · resets 2h10m · 7d ▰▰▱▱▱▱▱▱▱▱ 18% · 5h full in ~3h05m`:
  the 5-hour and 7-day window use, the 5-hour reset countdown, and the first window that fills before
  it resets at the current burn rate. The rate needs samples over a twentieth of the window (15 min
  for 5h, 8.4 h for 7d); `collecting burn rate` shows only until the first window has a rate, so for
  the first 8.4 h the forecast covers the 5-hour window only and `nothing hits 100% before reset` says
  nothing about the week. At most 240 samples are kept: while the newest is closer than window/240 to the
  one before it (75 s for 5h, 42 min for 7d), a new reading replaces it, so one reading a minute gives 2-minute samples for 5h and about 42-minute ones for 7d. Samples persist in the plugin store (key
  `quota-samples`) across sessions. No row when the host reports no limits (an API key, no subscription).
- **Context fullness.** Pane row `▰▰▰▰▱▱▱▱▱▱ 42%  84k/200k`: the main session's context use after its last
  response, green, orange from 60% and red from 80%. From 80% the band above the prompt also shows
  `ctx ▰▰▰▰▰▰▰▱ 85%  near full: handoff or /compact`, in any session.
- **Cache.** Pane row `94% hit`: the main session's cache read / all input, the same ratio `desk tokens`
  reports per day. No dollar amount: cost differs by plan.

## Cold-cache guard (in a desk)

When you send a prompt and the main cache has been idle past its hour with 50k+ tokens of context,
the mod logs what the send costs: `cache cold for 12m: this send re-writes ~330k tokens, ~20x a warm
turn's input`. The send goes through. With `AGENT_DESK_COLD_GUARD=refuse` in the session's
environment, the first such send is dropped with that text instead, and the resend goes through.
The mod stores the time of the last main request (once a minute), so a `/reload-plugins` keeps the
cache's real age (the stored time is deleted when the session ends, a reload keeps it). A session that starts with a context already in it and no stored time (a resume
after a restart) counts as cold until its first request, and the warning says `cache age unknown
after a restart` instead of a number of minutes.
Only your own sends are checked, not slash commands or plugin and peer messages. After a cold write
lands (the send above, or a turn that rewrote half its context without reading it back from the
cache, which a big file read does not), warm-hold arms for 3 hours even
with no agents running, so the rewrite is not paid again soon. There is no dollar figure, because
the kit keeps no price table.

## Warm-hold (in a desk)

While this session has agents pending or running, the mod pings the main session 50 minutes after
its last request, just before the cache's hour, so the next turn reads the context instead of
rewriting it. The pane's Warm row shows `2 agents running, ping in 12m`, and its button
toggles `auto` / `off` for this session only (never stored: a new session starts on `auto`). While
`off` the hold never arms or pings, and the cold-send warning drops its "Warm-hold arms" sentence. The hold stops, and
says why (`warm-hold off: ...`), when the cache is already cold, after 4 hours (the cap; a request of the main session restarts the 4 hours, pings do not), when a
ping fails, or when a ping finds the cache gone. After a cold write it arms with no agents running
(see the cold-cache guard above). The ping is a model fork whose reply is the word `ok`.

## Auto-compaction prune

On an automatic compaction, in the main session and in subagents, the mod first cuts re-readable
tool output: an output over 1500 characters keeps its first 400. The first message and the newest 8 messages, the
output of `Agent` and `Task`, errors, and snapshots of state that has moved on (`git status`,
`git stash list`, either one also as `git -C <path> ...`, `gh run view`, `gh pr checks`, through Bash or PowerShell) stay as written, and the file-write tools' inputs
are shortened the same way, unless the write ran in parallel with another call of its response: the
engine would then lose those calls' results. The conversation stays word for word. If that saves under 30% the
engine's own summary runs instead, as it does for a manual `/compact`. A toast says
`tool output cut, context -N%`. A prune error never blocks compaction.

## Desk pane

In an interactive session inside a desk, or once a surface attaches (the VS Code extension, the desktop app, a phone), the mod opens the **Desk** pane (`desk-status`) beside the
chat. One page, no tabs, the same sections as the [VS Code extension](../vscode/README.md), in this order: the trunk line (CI of each repo's default branch, with the kit version under it, orange when a newer public release is out); any `Warning:` line `desk status` gives (orange, such as a refused `desk.config.json`); a line counting what needs you
(`▲ Needs you: 2 decisions waiting · 1 fixes needed`, each item in its own colour; red trunk CI, unknown trunk CI and PRs asking for changes count, a ready branch does not; `✓ All clear` when nothing does); **Decisions** (each waiting decision with its options and whys, the recommended option the primary button, Other, your own words, on demand; a decision with a `preview` draws its rows as a checklist, every row checked, and option 1 becomes `Confirm (k of n)`, which runs `desk decide T-n --rows <ids> --pick 1`, while the other options and `Other…` work as before and `/decide T-n --rows a,c --pick 1` can be typed);
**Branches** grouped Needs action, Ready to merge and In progress (one row per branch with one state word such as `ready`, `rebase` or `fixes needed`, who holds it and its active todos; claims with no branch; a branch's PR is a pill on its row, and a review asking for changes puts it in Needs action; Teammate PRs, other people's open PRs, folded and never counted as needing you);
**Sessions** (each running session by its transcript title and agent count, marked `this session` when it is; the agents the mod tracks follow, first seen on the minute tick); **Todos** (folded, labelled `work N · your checks M · measurements X · parked K`; what is open and not on a branch, active first, then by priority, the first 8 of each area and `+N more`; owner decisions, ideas and debt stay out, an active one excepted);
and **Meters** (folded, today's Tokens beside the label; unfolded: Context, Quota, Cache with the output style (`default` when none), Warm (the keep-warm toggle and why), Roots, Overlaps by file, the top three and `+N more`). The status sections refresh from `desk status --json`: within about 5 seconds when `todo.jsonl`, `board.jsonl` or `decisions.jsonl` changes (a look at the files every 2 seconds, then a `--cached` run that reuses GitHub's last answers), and with a fresh GitHub round at start and every minute. A band above the prompt shows
`⚑ 2 decisions waiting` with a `Decide (n)` button, and the near-full context row (any session).
Either button walks the waiting decisions in a dialog: the question, its context and each option's why above the options,
Other for your own words. A chosen option records its short label; your own words are recorded after redaction, on one line, cut to 1000 characters (`desk decide`); a toast says when redaction changed them. The next decision follows;
closing the dialog records nothing and gives the reason in a toast. A decision with fewer than 2 or more
than 4 options shows in a toast instead and, where the surface's prompt box takes it and holds no draft,
leaves `/decide T-n ` there: type the ruling, Enter. Otherwise type the printed Answer line.
Two commands are registered: `/desk` opens the pane, and `/decide` walks the waiting decisions in the same dialog as the button
when the next one has 2 to 4 options, and its answer names the way out if no dialog opens. With none waiting, with other option counts, or
where no dialog is possible, as in `-p`, it prints the next one as text. As
`/decide T-n <ruling>` or `/decide T-n --pick <n>` it records one (it runs `desk decide`). If `/decide` is not in your slash menu, as seen in VS Code, use the plugin's
`decide` skill: plugin skills are listed namespaced, so `/agent-desk:decide`. It does the same walk with AskUserQuestion (each option's why as its description). The pane's data are plugin atoms whose
shapes (`status-4`, `err-1`, `meters-2`, `warm-1`, `style-1`, `agents-1`, `open-1`) are declared in `types/index.d.ts`. The pane and the VS Code view both draw from one view model, `hooks/viewmodel.mjs`; the VS Code extension loads that file from the kit it ships with.
