---
name: plan
description: Cut agreed work into small ordered tickets that each deliver something checkable, and say how it is tested. Use when the agreement is confirmed and the developer wants a plan or tickets, or when a ticket turns out to be too big, missing or in the wrong order.
allowed-tools: Bash(node "${CLAUDE_PLUGIN_ROOT}/tools/flow/flow.mjs" *), PowerShell(node "${CLAUDE_PLUGIN_ROOT}/tools/flow/flow.mjs" *)
---

# Plan

The agreement says what will be true. The plan says in which order it gets there, and how it is tested. It adds nothing to what
was agreed: if a question comes up that the agreement doesn't answer, go back to `engineeringflow:shape` with that question.

Done when every point has a ticket and the developer has approved the plan.

`FLOW` means `node "${CLAUDE_PLUGIN_ROOT}/tools/flow/flow.mjs"`, run in the product repo. Run `FLOW status` first and work by the
rules it prints. If the stage is still shape, finish `engineeringflow:shape` first. Texts go in through a quoted heredoc in Bash.
In PowerShell, write them with the Write tool to a temporary file outside the repo and pass `--file <path>`: a pipe can damage
special characters.

## 1. Say how it is tested

Look at the tests the repo has. Then add a section to the agreement (`FLOW read agreement`, `FLOW write agreement`):

```markdown
## Testing
<where the automated tests go in, which points a person checks by hand, and why>
```

## 2. Cut the work

A ticket is a piece that works by itself: after it, the build is green and someone can see or call something new. Cut along
behaviour, not along layers; "the database part" shows nobody anything.

- First comes what could prove the approach wrong.
- A ticket waits for another only when it can't be built without it.
- When the same edit is needed in many places, let old and new work side by side: one ticket brings in the new way, one per
  project moves over, the last one takes the old way out.
- One reviewer should be able to read a ticket's change in one sitting. If the whole work is that small, make one ticket.

```
FLOW ticket add --title "<title>" --covers B-1,UI-1 --after T1 <<'EOF'
**Delivers:** <what works after it that didn't before>

**Notes:** <only what the agreement and the code don't show>
EOF
```

Leave the notes out if there is nothing. A point may be covered by two tickets when it is only true after the second one.

## 3. Approve

- **Without a board:** show the plan in your message, an overview (ticket, title, covers, waits for) and then the texts. Ask the
  developer to approve or correct it, and wait. After the yes, `FLOW stage build`.
- **With Azure DevOps:** the approval is the gate. Run `FLOW stage build` and `FLOW ticket T1 --state doing`, look at
  `FLOW publish --preview`, and run `FLOW publish`. The question shows the developer the spec and every ticket.

If they want something else, change it and show it again. Then go on with `engineeringflow:build`.

## Changing a plan later

- Change, split, reorder or remove tickets that are not done. Say what changed and why.
- A done ticket stays as it is, because it shows what was built. New work gets a new ticket.
- Something that was agreed but never built gets a new ticket that covers the same point.
