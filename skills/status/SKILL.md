---
name: status
description: Show every work item in progress on this machine, refresh their state from Azure DevOps, and tidy up - close merged ones, flag stale ones, clean old archives.
disable-model-invocation: true
---

# Status

The developer's overview of local work, across all worktrees and sessions. Read `${CLAUDE_PLUGIN_ROOT}/RULES.md`
first. `FLOW` and `ADO` are the tools it names.

## 1. Refresh

`FLOW sync` refreshes PR and work item state for every open item (a completed PR moves its item to `merged`). Then
`FLOW status`.

## 2. Report

One line per work item, most recent first:
`id · title · stage · branch · PR (status, approvals) · worktree (clean/dirty) · last activity`.
Then what each one waits on, from its stage: the developer's approval, a reviewer, a build, a merge. Flag:
- **merged** items: ready to close;
- **stale** items: no activity for 30 days (`FLOW clean` lists them);
- a worktree that no longer exists, or a dirty worktree on a merged item;
- a work item that was closed or removed on the board while still in progress here.

## 3. Tidy, on the developer's say-so

Offer what applies, with AskUserQuestion when there's a choice:
- **Close merged items**: `FLOW close <id>` (dry run) shows the worktree and branch it removes; `--yes` on approval.
- **Stale items**: resume (`engineeringflow:next` with the id), park (leave it), or close without merge
  (`FLOW close <id> --force`, which deletes the unmerged local branch: say so).
- **Old archives**: `FLOW clean --older-than <age>` (dry run) lists what it purges; `--yes` on approval.
- **Move an item** to another stage: `FLOW move <id> <stage> --reason "..."`.

Never close, force or purge without the developer's explicit yes for that item.

## 4. Pick up

If the developer wants to continue one, hand over to `engineeringflow:next` with its id. Several can be in progress:
each has its own worktree, so a separate session per work item can run side by side.
