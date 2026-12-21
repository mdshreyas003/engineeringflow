---
name: spec
description: The spec stage of a work item - shape it with the developer, write the technical spec and plan implementation Tasks locally, and publish them to Azure Boards only on the developer's approval.
---

# Spec

Turns the PM's work item into the developer's technical spec and a set of implementation Tasks. Read
`${CLAUDE_PLUGIN_ROOT}/RULES.md` first. `FLOW` and `ADO` are the tools it names.

Entry: `FLOW show <id>` says stage `spec`. Exit: the spec Task and the implementation Tasks exist on the board, and
the stage is `build`.

## 1. Worktree

`FLOW worktree <id>`. Shaping may add glossary terms and ADRs; they belong on the work item's branch.

## 2. Shape

Done when every question the spec depends on has an answer, or is written down as an assumption.

Work from `context.md` (`FLOW show <id>` → `files.context`). Read `GLOSSARY.md` and the ADRs in `docs/adr/` that touch
the area, in the worktree. Then run `/grill-with-docs` on the work item, with the worktree as the place for
`GLOSSARY.md` and ADR edits. Log each settled question as a `decision`.

A question only running code can answer goes through `/prototype`; log what it showed.

## 3. Write the spec

Write `spec.md` (`files.spec`). It speaks to developers and reviewers, and refers to the PM's text instead of
repeating it:

```markdown
# SPEC: <work item title>

Work item: <type> <id> (<url>)

## Problem
The problem in the developer's words, and how it reads against the PM's description.

## Solution
What will change, from the user's point of view, then the shape of the technical change.

## Acceptance criteria
The work item's criteria made testable, one per line, plus any the shaping added (marked as added).

## Implementation decisions
Modules touched and their interfaces, schema or API changes, ADRs written or relied on. No file paths or code,
except a prototype snippet that pins a decision better than prose.

## Testing
The seams tested at (prefer existing ones, the highest that works), what the tests prove, prior art in the test project.

## Out of scope
## Open questions and assumptions
```

## 4. UI contract and mock (UI items only)

An item whose change touches a `.razor` file is a UI item: run `FLOW set <id> --ui true` as soon as that is clear.
`FLOW approve` then refuses to leave spec until `ui-contract.md` holds at least one `UI-<n>` row. No Razor is written
before the contract and the mock are approved.

Done when the developer has approved the contract and the mock together.

1. Read the product repo's `.claude/product-interaction/app/UI.md`, the design catalogue. It decides which component
   fits which case and what to reuse. If it is missing, say so and stop for the developer.
2. Copy `${CLAUDE_PLUGIN_ROOT}/templates/ui-contract.md` to `files.uiContract` (`FLOW show <id>`).
3. Run `/grill-with-docs` on the UI, one contract heading at a time: screens and entry points, components, states
   (empty, loading, populated, error, disabled, permission), interactions in both directions, layout rules, out of
   scope. Fill each row as it is settled, with an id `UI-<n>` and the tag `visual` where the look matters.
   - Each component row cites a UI.md rule. Where none fits, write `new pattern:` and why, and ask the developer for
     an explicit yes. On a yes, add the pattern to UI.md as a rule and log a `decision`.
   - Copy is exact: the resource key with the English and German text, as the app's `.resx` files spell them.
4. Build a clickable HTML mock with `/prototype`: one self-contained file that looks like MudBlazor (Material
   typography, MudBlazor spacing and colours, the app's toolbar and layout) and uses real DDQM names (machines,
   axes, traces as the data has them), with every state and interaction in the contract reachable. Save it as
   `files.uiMock` (`items/<id>/ui/mock.html`) and a screenshot per state as `screenshots/mock-<UI-id>.png`.
5. Show the developer the contract and the mock together. Iterate until they approve both. Log their words as a
   `decision`, naming the contract's rows and any new patterns.

## 5. Plan the Tasks

Split the work into tracer-bullet Tasks, as `/to-tickets` describes: each a thin, complete, verifiable slice through
every layer it touches, sized for one fresh session, prefactoring first. Give each Task its blocking edges. The
developer's choice for this repo: **always create new Tasks**; leave the work item's existing Tasks untouched.

Add the plan to `spec.md` as a last section, `## Tasks`: numbered, title, what it delivers, blocked by. For a UI
item, each UI Task names the `UI-` rows it delivers; together the Tasks cover every row.

## 6. Approval

Show the developer `spec.md` and the Task list (and for a UI item, the approved contract and mock), and what
publishing will create:
- the spec Task: `SPEC: <work item title>`, tag `spec`, the spec as its description, remaining work 0;
- one Task per plan entry, with its acceptance criteria and blocking edges;
- all children of the work item, in its area and iteration.

Iterate until the developer approves. Log their words as a `decision`.

## 7. Publish

Only after approval. Read the work item's `area` and `iteration` with `ADO show <id>`, then:

```
ADO create --type Task --title "SPEC: <title>" --description-file <spec.md> --parent <id> --area "<area>" --iteration "<iteration>" --add-tag spec --field remaining=0
FLOW set <id> --spec-task <new id>
```

Then the Tasks, blockers first, so each `--blocked-by` points at an id that exists:

```
ADO create --type Task --title "<title>" --description-file <task.md> --parent <id> --blocked-by <task id> --area "<area>" --iteration "<iteration>"
FLOW set <id> --task <new id>
```

A Task's description: what to build (behaviour, not layers), its acceptance criteria as a checklist, and
`Spec: SPEC task <spec id>`. Replace the plan's numbers in `spec.md` with the real ids.

Then `FLOW approve <id> --note "<the developer's approval>"`, and log what was published (ids and titles).

## Changing the spec later

During build or review, a spec change is made in `spec.md` first, shown to the developer, and on approval pushed with
`ADO update <spec task> --description-file <spec.md>` and logged as a `decision` with the reason.
