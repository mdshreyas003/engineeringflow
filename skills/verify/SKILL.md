---
name: verify
description: The verify stage of a work item - the developer checks the implementation, runs the app and tests by hand, with an optional independent code review and UI test by subagents, then approves moving to the PR.
---

# Verify

The developer's own check before anything is shared. Read `${CLAUDE_PLUGIN_ROOT}/RULES.md` first.

Entry: `FLOW show <id>` says stage `verify`. Exit: the developer has tested it and approved, the evidence is in
`verify.md` and `screenshots/`, and the stage is `pr`.

## 1. Checklist

Write `verify.md` (`files.verify`): one line per acceptance criterion in `spec.md`, each with how to check it by hand
(page, data, steps, expected result), plus the edge cases the build turned up. Columns: check, how, result.

## 2. Hand it to the developer

Show the developer:
- what was built, in two or three lines, and the commits;
- how to run it: the app from the work item's worktree (per `.claude/product-interaction/app/APP.md`, with the
  worktree as the working folder), and the data it needs;
- the checklist.

Then offer the two optional checks, which run in parallel while the developer tests:
- **Independent review**: the `engineeringflow:reviewer` agent reads the diff against the spec and `AGENTS.md`
  without your context, so it catches what you're anchored on.
- **UI test**: the `engineeringflow:ui-tester` agent drives the running app through the checklist's UI checks and
  takes screenshots into `screenshots/`.

Start the ones the developer picks with the Agent tool, giving each the work item id, the worktree path, the paths
of `spec.md` and `verify.md`, and (UI test) the app's URL.

## 3. Collect results

Fill the result column as results come in: the developer's own findings in their words, the agents' findings with
their evidence. Screenshots go in `screenshots/` with a name that says what they prove
(`<check>-<before|after>.png`). Log a `test` entry per round, and a `review` entry for the reviewer's points.

A failed check sends the work back: `FLOW move <id> build --reason "<what failed>"`, fix it in the build stage, then
return here.

## 4. Approval

When every check passes or the developer accepts a known gap (logged as a `decision`), ask for approval to prepare
the PR. On approval: `FLOW approve <id> --note "<their words>"`.
