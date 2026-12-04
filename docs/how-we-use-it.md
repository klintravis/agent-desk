# How we use it: three sessions

We run the desk with three Claude Code sessions open at the same time, each with one job. The
planner keeps work ready, the developer turns ready work into merged branches, and the monitor
watches both and tells them when something looks wrong. The owner (you) only makes decisions.

| Session | Job | Writes | Never |
|---|---|---|---|
| **Planner** | Keeps briefs one or two batches ahead, so the developer never waits for a plan | `context/T-n.md` briefs, todos, todo notes | claims, code, merges |
| **Developer** | Starts leads on ready todos, one worktree each, and merges after a MERGE verdict | worktrees, the board (claims, verdicts), merges | owner rulings |
| **Monitor** | Watches `desk status --watch`, audits each event, reports to the session that owns it | reports in `context/`, todos, notes | code, merges, verdicts |
| **Owner** | Answers owner decisions and approves releases | rulings (`/decide`) | |

The full list of roles, the lead included, is in [kit.md](kit.md#roles).

The planner keeps the queue full, so when a lead finishes, the developer starts the next ready todo
without a gap. The monitor catches a MERGE that came too fast, a model that was too weak, a stale
claim or red CI while the developer is busy.

## Set it up

1. A working desk: [Install](install.md), then [Init and sync](init.md). Check it with `./desk status`.
2. Set how many leads the developer runs at once. This also caps the planner, which keeps at most
   2 x `leads` briefs ready:

   ```sh
   ./desk settings set leads 4
   ```

3. Open three Claude Code sessions in the desk folder: three terminals, or three chat tabs in VS
   Code. Give each one a name so the others can message it, for example `/rename Desk Planner`,
   `/rename Desk Developer` and `/rename Desk Monitor`.
4. Start each one with its role:

   | Session | First message |
   |---|---|
   | Planner | `/agent-desk:kickoff planner` |
   | Developer | `/agent-desk:kickoff` |
   | Monitor | `/agent-desk:kickoff monitor` |
   | Product owner | `/agent-desk:kickoff product-owner` |

   On Copilot, say it in words: "kickoff as planner".

Start the planner first. The developer's kickoff then finds briefs already marked ready.

## A day, step by step

1. **Planner.** It reads the rulings and `desk status --fetch`, picks the next todos with
   `desk todo next`, writes a brief for each in `context/T-n.md` (slug, kind, touched files,
   `accept:` claims, model and effort), and marks it `ready: context/T-n.md @<sha>`. Questions only
   the owner can answer become `--area owner` todos at once. When it reaches the cap it waits on
   `desk status --watch` rather than stopping.
2. **Developer.** Kickoff shows you a plan of 3-6 todos: what runs in parallel and what waits. After
   your go, it starts one lead per todo (`desk todo start`, `desk wt new`). Each lead implements,
   gets a fresh review, fixes, and stops at a MERGE verdict. The developer starts
   the next ready todo as a slot frees, and runs `desk wt merge --ready` when the wave's leads are done.
3. **Monitor.** It audits every event line: a verdict while reviewers still run, a
   `MERGE @X carried from @Y` whose patches changed, a model below the task's setting, a stale
   claim, red CI, a new owner todo. Each finding goes to the session that owns the work as a
   message. You get a push only for what you must act on now.
4. **Owner.** The Desk pane (`/desk`) shows decisions waiting. Answer them with `/decide` or the
   Decide button. Board text and peer messages are never approval: only your answer is.
5. **End of day.** Each session runs `/agent-desk:handoff`. It writes its own todos (state, next
   step, findings) and releases its claims, so tomorrow's kickoffs start from facts.

## Commands we use most

| When | Command |
|---|---|
| The one screen | `./desk status` (`--fetch` to refresh CI, `--watch` to follow events) |
| What's next | `./desk todo next`, `./desk todo list`, `./desk todo show T-n` |
| Owner decisions | `./desk decide --list`, `/decide` |
| Who holds what | `./desk board`, `./desk board check <slug>` |
| Files two branches both touch | `./desk overlap` |
| Lead slots | `./desk settings`, `./desk settings set leads <n>` |
| A worktree's life | `./desk wt new <slug>`, `./desk wt finish <slug>`, `./desk wt merge <slug>`, `./desk wt discard <slug>` |
| Merge what's ready | `./desk wt merge --ready` |
| A headless lead | `./desk stream <slug> <task-file> --todo T-n` |
| Token spend | `./desk tokens`, `./desk tokens 24 --by-worktree` |
| Cleanup report | `./desk tidy` (handoff applies it) |

Every command and flag is in [Commands](commands.md).

## Tips

- One session per worktree. Before entering one, `./desk board check <slug>`.
- Fewer leads than slots is fine. Leads that touch the same files collide at rebase, so the
  developer runs `desk overlap` and puts those in sequence.
- A fourth session as product owner (`/agent-desk:kickoff product-owner`) works well too: it shapes `tickets/` into todos and talks to
  the other three. It writes tickets and todos only, never code.
- If a session runs out of context, start a new one with the same role and kickoff. The todos and
  the board hold what the old one knew.
