---
name: build
description: The build stage of a work item - implement its Tasks test-first in the work item's worktree, commit locally, and stop for the developer's approval before verification. Nothing is pushed.
---

# Build

Read `${CLAUDE_PLUGIN_ROOT}/RULES.md` first. `FLOW` and `ADO` are the tools it names.

Entry: `FLOW show <id>` says stage `build`. Exit: every planned Task is implemented, `FLOW verify <id>` is green, the
developer approved, and the stage is `verify`.

## 1. Next Task

`ADO frontier <id> --skip-tag spec` lists the work item's open Tasks, ready ones first. Take the first ready Task that
`FLOW show <id>` lists under `tasks` (the ones this work created). Read it with `ADO show <task>` and the spec
(`files.spec`). State its title to the developer.

A long build runs one Task per session: after a Task is committed and logged, the developer may `/clear` and say
"next"; the record carries everything over.

## 2. Implement

In the worktree only (`worktree.path`). Follow `AGENTS.md` for architecture and conventions, and drive the change
with `/tdd` at the seams the spec names: one failing test, the code that makes it pass, repeat.

Commit locally as you go: `git -C <worktree> commit`, subject `<imperative summary> #<task id>`. Never push in this
stage.

Log a `change` per meaningful step (what behaviour now exists, the key symbol) and a `decision` whenever you choose
between approaches, with the reason. When the developer steers, log their words.

### A UI Task (`FLOW show <id>` says `ui: true` and the Task touches `.razor`)

The approved contract and mock are the spec for the screen; your own taste is not.

1. Re-read `files.uiContract`, the mock (`files.uiMock`) and the product repo's
   `.claude/product-interaction/app/UI.md`. Tell the developer which `UI-` rows this Task covers.
2. **Journey first (red).** Write the assertions for those rows in `files.uiJourney` (`items/<id>/ui/journey.cjs`,
   in the record, not the repo), one block per row, named by its id, asserting what the contract says is visible,
   the exact EN copy, and both directions of each interaction. Follow the locator rules in UI.md. Run
   `node <product repo>/.devcontainer/local/ui/run.cjs <id>` against the app built from the worktree and see the
   new rows fail for the right reason.
3. **Then the Razor (green).** Reuse before you create: search `MachineFingerprint.SharedUI` and the existing dialogs
   and pages for the element first, and follow the UI.md rule the contract row cites. A component the contract does
   not name, or a pattern UI.md does not have, goes back to the developer before it is written. User-visible text
   goes in the `.resx` files with the contract's EN and DE copy. Rebuild, rerun `ui/run.cjs <id>` until the rows
   pass, and keep earlier rows passing.
4. For a `visual` row, compare the run's screenshot with `screenshots/mock-<UI-id>.png` by eye and say what differs.

Log a `test` entry with the rows covered and the run's result. A row that cannot be met as written is a spec change
(see the spec skill), not a quiet deviation.

## 3. Check the Task

`FLOW verify <id>` builds and tests in the worktree. Done when it is green and the Task's acceptance criteria each
have a test or a stated reason; for a UI Task, its `UI-` rows pass in `ui/run.cjs <id>`. Log a `test` entry with
the result. Mark the Task in progress or done on the board only with the developer's approval (RULES.md): batch
these updates and show them.

## 4. Approval

When every planned Task is done: run `/code-review` on `origin/main..HEAD` in the worktree, fix what it finds, verify
again. Then show the developer: the Tasks done, the commits (`git -C <worktree> log --oneline origin/main..`), the
review result, for a UI item the contract rows with no journey yet, anything left open. On their approval:
`FLOW approve <id> --note "<their words>"`.
