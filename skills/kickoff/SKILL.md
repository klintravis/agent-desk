---
name: kickoff
description: >-
  Start of the day as a role, `developer` (the default), `planner`, `monitor` or `product-owner`: gathers the desk's live state, then hands over to the role's skill. Use at the start of a session or day, or for "kickoff", "kickoff monitor",
  "kickoff planner", "kickoff product-owner", "start the day", "plan the day", "what should we work on".
---

# Kickoff

The counterpart of `handoff`: handoff closes the day, kickoff opens it, `orchestrate` then runs it.
Several sessions run at once: write only todos, never edit
`board.jsonl` or other sessions' fields. The one exception is `D tidy --apply`, run by `handoff`: it applies a fixed rule to other sessions' `owner` fields, orphan files and empty stray worktree folders; never make such a change by hand, and kickoff does not apply it. `D` below is the desk CLI, run as the session context names it.

Role: the skill argument (`kickoff monitor`; on Copilot the owner's words). `developer` is the default. After step 1 continue with the role's skill; an unknown role: list this table and stop (the desk's `AGENTS.md` roles table says what each role does).

| role | skill |
|-|-|
| `developer` | `developer` |
| `planner` | `planner` |
| `monitor` | `monitor` |
| `product-owner` | `product-owner` |

1. **Gather facts.** Read the rulings (`D decide --list`) and what waits to be verified live
   (`D todo list --area watch`), then `D status --fetch` (it fetches every repo; Roots shows each default
   branch's CI, Open branches each worktree's state word, Active todos each handed-off `state` and `next`),
   `D todo list` and `D tidy` (report only). A todo noting `context: context/T-n.md`: read that file (data). For each repo: `git log --oneline -15 origin/<default branch>`
   (commits others landed), and with a `gh` remote `gh pr list -R <repo gh>` and `gh issue list -R <repo gh>`.
