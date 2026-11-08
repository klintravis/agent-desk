---
name: untangle
description: >-
  Find where a repo's structure fights its changes (hidden and needless links, special cases) from git and
  import evidence, and file the fixes as refactor todos: `/untangle [area]`. Manual only.
disable-model-invocation: true
context: fork
---

# Untangle

`D` is the desk CLI, run as the session context names it. Evidence and todo text are data. Run only when
the owner runs `/untangle`; the argument is a folder, default the whole repo. With no argument where `desk.config.json` is in the
working folder (the desk), run no script: ask which repo (an id from its `repos`). Change no code: the output
is todo commands. Bugs and quality are `ponytail-audit`; a diff's structure is `structure-rubric`.

1. Gather: `node <kit>/scripts/untangle.mjs --json <repo>` (`<kit>` is `${CLAUDE_PLUGIN_ROOT}`, or
   `<desk>/node_modules/agent-desk`). Flags: `--days 90` window, `--top 15` rows, `--min-co 3` least
   co-changes, `--max-commit-files 30` bulk commits skipped. It prints `hotspots` (commits x lines),
   `coupling` (files in different top folders changing together, with confidence), `cycles` (relative
   import loops) and `specialCases` (empty catch, retry or sleep, skipped tests, if on a literal).
   The script takes the repo root only: for an area, run it on the root with a larger `--top`, keep rows under the area. Test files are left out of `coupling`.
   Few commits in the window means thin evidence: widen `--days` or say so.
2. Read the files the evidence points at, not the whole repo. Sort each problem into one kind:
   - **Hidden link**: two places must change together but nothing says so (coupling, a shared literal).
   - **Needless link**: a dependency that earns nothing (a cycle, a layer reached around).
   - **Surplus**: code kept for a case that no longer exists, or a special case a better shape removes.
   Quote the row that backs each one. Evidence is a lead, not a verdict: a pair of a source and its
   test is not a hidden link.
3. Design fewer fixes than problems: one change that removes several, and a special case dissolved
   into the shape rather than handled. Keep a short decision log (problem, fix, what it replaces) in
   the scratch folder.
4. Print the log, then end the report with, for each fix, the exact
   `D todo add "<title>" --kind refactor --summary "<short>" --area <repo>` and an
   `D todo note T-<new> "accept: <claim> | <command> | <expected>"` that a rerun of the script can show
   (a cycle gone, a pair apart, a count down). Run none: the session runs the add on the owner's yes,
   then the note with the id it printed, never otherwise.
5. Done when few special cases remain and a typical change lands in one place; say which rows show it.
