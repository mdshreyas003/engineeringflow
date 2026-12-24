# The flow model

It defines what each stage produces, how work moves forward and back, and what happens to everything already written when it
moves back. `tools/flow/model.mjs` carries out these rules, and `tests/flow.test.mjs` checks them. The diagrams use UML
notation (state machine, class, sequence, activity).

## 1. The idea in four rules

1. **Every fact has one owner.** What was agreed is written once. Later stages point to it and don't repeat it.
2. **Agreed points have a number.** `B-2` is behaviour point 2. If its meaning changes, it becomes `B-2 r2`, its second
   revision. Numbers are never reused.
3. **Go back to the stage that owns the wrong fact.** Change it there, and only there.
4. **Coming forward again is not a restart.** Only what is *outdated* or new goes through the stages again.

*Outdated* means: a ticket or a result points to an older revision, or the code behind a result was corrected after the check.

## 2. Artifacts

| Stage | Artifact | Owns | Local mode | Azure mode |
|---|---|---|---|---|
| Before | **Story** | Who needs what, and why | Asked from you, kept in the workspace | The work item |
| Shape | **Agreement** | The numbered points and what is left out. Plan adds how it is tested. | Workspace | Child item `SPEC: ...`. For small work, the pull request text. |
| Plan | **Tickets** | The order of work, and which points each one covers | Workspace | Child items |
| Build | **Code and tests** | How it works | Git branch | Git branch |
| Build, Deliver | **Findings** | What is wrong in the code: from the reviewing agent, a failed check, CI, a merge conflict or a review comment | Workspace | Workspace; review comments in the pull request |
| Build, Deliver | **Results** | One result per point, and how it was checked | Workspace | Workspace, shown in the pull request |
| Deliver | **Pull request text** | The explanation for the reviewer; results are filled in | Handed to you | Pull request |
| Deliver | **Replies** | The answer to each comment, and its resolution | Handed to you | Pull request threads |
| Any step back | **Change record** | Why an agreed point changed | Workspace | Comment on the spec, or on the work item |
| Shape | **Terms and decisions** | What outlives this work item | The repo, on the same branch | The repo, on the same branch |

The *spec* is not a second document. It is the agreement as the team sees it on the board.

### How they are connected

```mermaid
classDiagram
  direction LR
  class Story { title; text; versionRead }
  class Aspect { name; level; explained }
  class Point { id; revision; text; state }
  class Ticket { title; state }
  class Commit { hash }
  class Finding { source; state }
  class Result { outcome; how; time }
  class Thread { state; reply }
  class Change { reason; decidedBy }
  Story "1" *-- "5" Aspect
  Aspect "1" *-- "0..*" Point : settles
  Ticket "0..*" --> "0..*" Point : covers revision
  Commit "0..*" --> "0..1" Ticket : implements
  Result "0..*" --> "1" Point : checks revision
  Finding "0..*" --> "0..*" Point : touches
  Thread "0..*" --> "0..1" Finding : reports
  Thread "0..*" --> "0..1" Change : causes
  Change "1" --> "1..*" Point : revises
```

**Covers** and **checks** remember the revision. That is what makes stepping back cheap: the plugin can calculate what is
still valid.

## 3. State machine of a work item

```mermaid
stateDiagram-v2
  direction LR
  [*] --> Shape : start
  Shape --> Plan : agreed
  Shape --> Build : agreed, one small piece
  Plan --> Build : every point has a ticket
  Build --> Deliver : nothing left to build
  Deliver --> Done : merged
  Done --> [*]

  Plan --> Shape : open question
  Build --> Shape : agreement is wrong
  Build --> Plan : cut or order is wrong
  Deliver --> Shape : agreement is wrong
  Deliver --> Plan : work is missing
  Deliver --> Build : code is wrong
```

A stage that isn't ready can't be skipped, but each open thing has an honest way out: withdraw the point, remove the ticket,
decline the finding, or accept the gap in a result. The reason is kept.

You can cancel from any stage, with a reason: the pull request is closed, open tickets are removed, and the branch is kept.
After **Done** nothing goes back. A later defect is a new work item that links to this one.

### Moving forward

| From | To | Condition |
|---|---|---|
| Shape | Plan | No aspect is open. There is at least one point, and you confirmed them. |
| Shape | Build | The same, and it is one small piece. The work item is then its own ticket. |
| Plan | Build | Every point is covered in its current revision, and you approved the plan. |
| Build | Deliver | No ticket is open, no finding is open, and every point is built in its current revision. |
| Deliver | Done | Every point has a result that isn't outdated: `pass`, or a gap you accepted. No comment is open. The pull request is merged. |

For the last two, the story must also be the version that was read. If somebody changed it, you see the change and decide
whether it touches a point.

### Moving back

| From | What happened | To | What is written |
|---|---|---|---|
| Plan | A question has no answer | Shape | A new point |
| Build | The code shows that the agreement is wrong or silent | Shape | Change record, new revision |
| Build | A ticket is too big, or in the wrong order | Plan | The open tickets |
| Deliver | A check fails, CI fails, there is a merge conflict, or a comment shows a defect | Build | A finding, **no ticket** |
| Deliver | Something agreed was never built | Plan | A new ticket |
| Deliver | A check or a comment shows that the agreement is wrong | Shape | Change record, new revision |
| Any | Somebody changed the story, and it touches a point | Shape | Change record, new revision |

A stage with nothing to do is passed without a question. A ticket in progress whose point changed starts again with its test.

## 4. Inside each stage

### Shape

```mermaid
stateDiagram-v2
  direction LR
  [*] --> Read
  Read --> Rate : story and code read
  Rate --> Research : unknown
  Rate --> Agree : a real choice
  Rate --> Confirm : all known
  Research --> Explain : findings shown
  Explain --> Research : not clear yet
  Explain --> Agree : you can explain it
  Agree --> Agree : next question
  Agree --> Confirm : nothing open
  Confirm --> Agree : correction
  Confirm --> [*] : confirmed
```

### Plan

```mermaid
stateDiagram-v2
  direction LR
  [*] --> Cut
  Cut --> Cover : tickets drafted
  Cover --> Cut : a point has no ticket
  Cover --> Approve : all covered
  Approve --> Cut : correction
  Approve --> [*] : approved
```

### Build, for each ticket or finding

```mermaid
stateDiagram-v2
  direction LR
  [*] --> Red
  [*] --> Change : nothing to test first
  Red --> Green : test fails as expected
  Green --> Tidy : test passes
  Tidy --> Red : next point
  Tidy --> Review : complete
  Change --> Review : complete
  Review --> Red : real finding
  Review --> TryIt : no finding open
  TryIt --> Red : you correct it
  TryIt --> [*] : accepted
```

What you check in *TryIt* is recorded as a result, so Deliver doesn't ask for it again.

### Deliver

```mermaid
stateDiagram-v2
  direction LR
  [*] --> Prove
  Prove --> Draft : every point has a result
  Draft --> InReview : raised
  InReview --> Sort : new comment
  Sort --> InReview : answered
  Sort --> Draft : only the text is wrong
  InReview --> Draft : abandoned, raise again
  InReview --> Merge : approved
  Merge --> InReview : merge refused
  Merge --> Learn : merged
  Learn --> [*]
```

If *Prove* or *Sort* finds a problem in the code, the tickets or the agreement, the work item leaves Deliver as in section 3.

## 5. Life of the parts

### Agreed point

```mermaid
stateDiagram-v2
  direction LR
  [*] --> Proposed
  Proposed --> Agreed : you agree, new revision if the meaning changed
  Agreed --> Proposed : change opened
  Agreed --> Withdrawn : no longer wanted
  Proposed --> Withdrawn : not wanted
  Withdrawn --> [*]
```

If a point was already built, withdrawing it is a new revision too: a ticket removes it, and a check confirms that it is gone.

### Ticket

```mermaid
stateDiagram-v2
  direction LR
  [*] --> Todo
  Todo --> Doing : claimed
  Doing --> Todo : given back
  Doing --> Done : accepted
  Todo --> Removed : not needed
  Doing --> Removed : cancelled
  Done --> [*]
  Removed --> [*]
```

**A done ticket is never reopened or rewritten.** It shows what was built. A changed point gets a new ticket.

### Review comment

```mermaid
stateDiagram-v2
  direction LR
  [*] --> Active
  Active --> Pending : needs a change
  Active --> Resolved : answered
  Pending --> Resolved : change pushed and named
  Pending --> Active : change dropped
  Resolved --> Active : reviewer reopens
  Resolved --> [*]
```

| Kind of comment | What you do | Status on Azure |
|---|---|---|
| Defect in the code | Fix it, name the commit | `fixed` |
| Question or misreading | Explain; make the code or text clearer if needed | `closed` |
| Another view that you don't follow | Say why | `wontFix` or `byDesign` |
| Changes the agreement | Say that it will change, step back, then name the commit | `pending`, then `fixed` |

## 6. Stepping back

### Where to?

```mermaid
flowchart TD
  A([Something is wrong]) --> B{Is what we agreed<br/>wrong or missing?}
  B -- yes --> S[Shape: change the point]
  B -- no --> C{Is work missing, too big<br/>or in the wrong order?}
  C -- yes --> P[Plan: change the tickets]
  C -- no --> D{Is the code<br/>or a test wrong?}
  D -- yes --> U[Build: fix the finding]
  D -- no --> E[Stay: correct the text,<br/>the check or the reply]
```

The agent doesn't ask you for a stage. It asks about the content, for example "Hide closed orders by default?", and works
out the stage itself.

### What happens to what already exists

| Artifact | An agreed point changes | Only the code is wrong |
|---|---|---|
| Agreement | New revision; the old text moves to the change record | Unchanged |
| Open ticket | Now covers the new revision | Unchanged |
| Done ticket | Stays; a **new ticket** covers the new revision | Stays; **no new ticket** |
| Small work without tickets | The work item itself is open again | Unchanged |
| Code and tests | The test changes first, then the code | A test that shows the defect, then the fix |
| Results | The changed point is checked again | The points that the fix touches are checked again |
| Pull request text | Results filled in again, explanation adjusted | Results filled in again |
| Pull request | **Back to draft**, so that nobody merges the old version | Stays open; the comment stays active |

Automated tests always run again before a merge. *Outdated* only decides which checks you repeat by hand.

### Example: a reviewer shows that the agreement is wrong

```mermaid
sequenceDiagram
  actor R as Reviewer
  actor D as Developer
  participant A as Agent
  participant W as Workspace
  participant Z as Azure DevOps
  R->>Z: "Closed orders should be hidden"
  A->>Z: read comments
  A->>D: This changes B-2. Hide closed orders by default?
  D->>A: Yes
  A->>W: B-2 becomes r2, with the reason
  W-->>A: B-2 r2 has no ticket, its result is outdated
  A->>D: One question with the new spec, the ticket and a short reply
  D->>Z: Approve (gate 1)
  Note over Z: spec updated, ticket added,<br/>comment pending, PR back to draft
  A->>A: test, code, review
  A->>D: Please try B-2
  D->>A: Works
  A->>D: One question with the new PR text and the reply
  D->>Z: Approve (gate 2)
  Note over Z: pushed, ticket done, comment fixed,<br/>PR ready for review
  Z-->>R: Reply with commit and new behaviour
```

All other points stay as they are: no new questions, tickets or manual checks.

### Rules for difficult cases

- **New revision, or only better wording?** If a test or a check would have a different outcome, it is a new revision.
- **The change is dropped:** the point keeps its revision, and nothing becomes outdated.
- **The same point changes a third time:** the idea behind it isn't clear yet. Its aspect goes back to Research.
- **Somebody merges too early:** the merge is a fact, so the work item is Done. What was still open becomes a new work item.
- **The work item is given to somebody else later**, for example to a tester: that is news, and it isn't claimed back.
- **A colleague takes a ticket:** its state follows the board from then on. Only they, or you after agreeing it with them on the
  board, can change it.
- **A branch with another name has a pull request already:** it is only used if it is linked to this work item.
- **Nothing is deleted.** Old revisions, done tickets and reasons stay readable.

## 7. Output format of each stage

### Shape: the agreement (on the board: the spec)

```markdown
# <title>
**Goal:** <who can do what, that they can't do now>

**Left out:** <what someone could expect, but won't get>

## Concepts and domain
- D-1: <a term and what it means here, or a rule that is always true>
- D-2 (assumed): <a point that nobody confirmed>

## Behaviour
- B-1: Given <situation>, when <action>, then <visible result>

## UI
| Point | Where and when | What the user sees or does |
|---|---|---|
| UI-1 | Orders, none yet | text "No orders yet", no table |

## Architecture
- A-1: <decision>, because <reason>. Turned down: <option>, because <reason>.

## Testing
<added in Plan: where the automated tests go in, and what is checked by hand>
```

A section without points is left out.

### Plan: a ticket

```markdown
**Delivers:** <what works after it that didn't before>

**Covers:** B-1, UI-1

**Notes:** <only what the spec and the code don't show>
```

The title is a field of its own, and the order is a link between tickets.

### Build: commit and hand-over

```text
Hide closed orders by default #<number of the ticket on the board>
```

Without a board there is no number, because it would point to something else in the repo's own tracker.

```markdown
**Works now:** <one or two sentences>
**Checked:** B-1 by <test>
**Tested after the code:** <points whose test passed at once, or left out>
**Please try:** UI-1: <steps, and what you should see>
**Review:** 3 findings: 2 fixed, 1 turned down because <reason>
```

### Deliver: the pull request text

```markdown
## What and why
## Where to look
## Going live
<order, settings, migration, and the way back>
## Results (agreed points: #<spec id>)
| Point | Result | How |
|---|---|---|
| B-1 | pass | <test> |
| B-2 r2 | pass | tried by hand: <what was seen> |
| UI-1 | not checked | <why, and that you accepted it> |
```

The title is `<title> #<work item id>`. Without a spec item, the table also shows the text of each point. Azure accepts at
most 4000 characters, so there the table gets shorter before the explanation does.

### Deliver: a reply

```markdown
<What changed, or why not.> <Commit.> <If the agreement changed: "B-2 now says ...".>
```

### Any step back: the change record

```markdown
**B-2 changed (r2)**
**Was:** <old text>
**Now:** <new text>
**Because:** <what turned out to be wrong, and where it was found>
**Decided by:** <name>
```

## 8. Your decisions and the gates

A *gate* is a moment when something leaves your machine. Related changes go out together, with one approval.
The question shows the texts themselves, so the approval doesn't depend on what the agent wrote before. The tool then sends
exactly what the question showed, and refuses if something changed in between.

| Moment | You decide | Local mode | Azure mode |
|---|---|---|---|
| Start | "I take this" | You tell the story | Gate: work item assigned to you and in progress. Small work: together with the pull request. |
| End of Shape | "This is what we mean", and which terms go into the repo | - | - |
| End of Plan | "Build it in this order" | - | Gate: spec and tickets, first ticket claimed |
| Each ticket | "This works" | - | Gate: ticket done, next one claimed |
| A point changes | "Change it like this" | - | Gate: spec, ticket, reply, PR to draft |
| Pull request | "Send this" | Gate: push | Gate: push, pull request, last ticket done |
| Replies | "Send this" | You paste them | Gate: push and replies |
| Merge | "Merge it" | You say when it is merged | Gate: merge, branch deleted on the server, board states |
| Cancel | "Stop this" | - | Gate |

Local mode asks you for the story and tracks the states itself. Azure mode reads both from the board and never asks for them,
nor for a local file.

A small fix needs three decisions: this is what we mean, this works (send it), merge it. With Azure DevOps the last two come
with Claude Code's question, because something is sent.
