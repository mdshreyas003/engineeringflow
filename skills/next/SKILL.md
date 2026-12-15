---
name: next
description: Lifecycle router for work items. Use when the developer says "next", "approve", "continue", "where are we" or "what now" about a Story, PBI, Bug, Task or PR, opens a new session on work in progress, or starts new work without naming a step.
---

# Next

Every work item moves through **intake → spec → build → verify → pr → review → merged → closed** on the developer's
machine, one approval at a time. Read `${CLAUDE_PLUGIN_ROOT}/RULES.md` first. `FLOW` and `ADO` are the tools it names.

## 1. Which work item

The id the developer named; else the one this session has been working on; else `FLOW status`: one item in progress
→ that one; several → ask with AskUserQuestion; none → `/engineeringflow:start`.

## 2. Where it stands

`FLOW show <id>`: stage, approvals, worktree, PR, the last journal entries. For stages pr and later, also
`FLOW sync <id>`. Say it in one line: `<id> · <stage>: <what happens now>`.

## 3. Run the stage

| Stage | Skill | Ends with |
|---|---|---|
| intake | `/engineeringflow:start` step 4 | the developer agrees on what it asks |
| spec | `engineeringflow:spec` | spec Task and Tasks published on approval |
| build | `engineeringflow:build` | Tasks implemented, verify green, approval |
| verify | `engineeringflow:verify` | the developer tested it, approval |
| pr | `engineeringflow:ado-delivery`, stage pr | PR raised on approval |
| review | `engineeringflow:ado-delivery`, stage review | threads answered, completed on the developer's yes |
| merged | `engineeringflow:ado-delivery`, after merge | closed locally |
| closed | none | report it; offer `/engineeringflow:status` |

"Approve" from the developer approves the current stage only, and only what they were shown. Record it with
`FLOW approve <id> --note "<their words>"` and continue into the next stage in the same turn only if they asked to.

A Matt Pocock skill the stage needs (`/grill-with-docs`, `/tdd`, `/code-review`, `/pr`, `/prototype`) that is missing:
do that part by hand to the same result, and say which skill was missing.

## 4. Learn

Done when every lesson from this turn is written or you state "no lesson". A lesson is a fact the next run would
otherwise rediscover by trial: an environment gotcha, a reviewer's standard, a command that changed, a developer
preference.
- Lessons about this work item go in its storyline (`FLOW log`).
- Repo-specific lessons go to the repo's playbook logs (`.claude/product-interaction/<branch>/logs/`).
- Lessons about how the developer works go to memory.
- A lesson seen twice is proposed for the skill that owns it; editing a skill waits for the developer's yes.
