---
name: ado-delivery
description: The pr, review and close-out stages of a work item on Azure DevOps - write the PR description from the developer's storyline with screenshots, raise the PR on approval, answer review comments and change code or spec, and close the work item locally after merge. Use for a work item id or PR to deliver, review comments to answer, or a merge to close out.
---

# ADO delivery

Read `${CLAUDE_PLUGIN_ROOT}/RULES.md` first. `FLOW` and `ADO` are the tools it names. Each step ends on a completion
criterion; move on only when it holds.

Find the work item: the developer names it, or `FLOW status` shows it, or the PR's linked work item
(`ADO pr show <pr>` → `workItems`) leads to it. A new session works from `FLOW show <id>` and the storyline alone.

## Conventions

| Key | Value |
| --- | --- |
| branch | `wi/<id>-<slug>`, the worktree's branch |
| PR title | `<imperative summary> #<id>` |
| PR target | `main` |
| linked work items | the work item, its spec Task and its implementation Tasks |

## Stage pr: write the description, raise the PR

Entry: stage `pr`. Exit: the PR exists with the description and screenshots, and the stage is `review`.

1. **Gather.** `FLOW storyline <id>`: the work item, spec, journal, checks, commits and screenshots.
2. **Write.** Draft `pr.md` (`files.pr`) with `/pr` for shape, in the developer's voice: what they understood the
   problem to be, what they set out to achieve, the decisions they made and why (from the journal's `decision`
   entries, with alternatives turned down), and how they know it works. Sections:
   - **Why**: the problem and the intent, in the developer's words, linking the work item and the spec Task.
   - **What changed**: by behaviour, naming the key symbol; ADRs added.
   - **How it was verified**: the checks from `verify.md` with results; the independent review and UI test, if run.
   - **Screenshots**: before/after, one line each on what it proves (placeholders until uploaded).
   - **Localization keys**: only when the branch adds keys. Run `git diff origin/main...HEAD -- '*.resx'` and list every
     added key in a table: key, English text, where it is used (file and element), and why it exists. Say which
     languages carry it and mention keys added to another language only (for example existing keys translated for the
     first time). Find the usage with a search for the key name; no keys added, no section.
   - **Not covered**: known gaps the developer accepted, follow-ups.
   No review history, no "AI" narration, nothing the journal doesn't support.
   Azure DevOps rejects a description over 4000 characters (HTTP 400): keep `pr.md` under that, tables terse.
3. **Approve.** Show the developer `pr.md`, the commits that will be pushed, and the commands below. Iterate on the
   text until they approve; their edits are their understanding, so take them literally.
4. **Raise**, only after approval:
   ```
   git -C <worktree> push -u origin <branch>
   ADO pr create --source <branch> --title "<summary> #<id>" --description-file <pr.md> --work-item <id> --work-item <spec task> --work-item <task>...
   FLOW set <id> --pr <pr id>
   ```
   Upload each screenshot with `ADO pr attach <pr> <file>`, put the returned URLs into `pr.md` as `![what it proves](<url>)`,
   and `ADO pr update <pr> --description-file <pr.md>`. If an upload is rejected (cross-tenant accounts), give the
   developer the screenshot paths to drag into the PR, and say which case applied.
5. `ADO pr checks <pr>`, report it, then `FLOW approve <id> --note "<their words>"`. Log the PR link.

## Stage review: answer comments, change things

Entry: stage `review`. Exit: every thread answered or resolved, checks green, the developer asks to complete.

Each round, from a fresh session or not:
1. **Read.** `FLOW sync <id>` (a completed PR moves the item to `merged`), `ADO pr threads <pr>`, `ADO pr checks <pr>`.
2. **Classify** each new thread: a real defect, a misread, a question, or a scope disagreement. Quote the line under
   discussion.
3. **Propose** to the developer, per thread: the code change, spec change or reply you'd make, and the thread status
   after it (`fixed`, `wontFix`, `closed`, `byDesign`). The developer picks.
4. **Change.** Code: in the worktree, test-first; `FLOW move <id> build --reason "<thread>"` when it's more than a
   small fix, and come back through verify. Spec: edit `spec.md` (see the spec skill's *Changing the spec later*).
   Verify again with `FLOW verify <id>`.
5. **Send**, only after the developer approves the batch: push, then `ADO pr reply <pr> <thread> --text "..."` with
   the commit sha, `ADO pr thread-status <pr> <thread> <status>`, and the spec Task update if the spec changed. Keep
   replies short, like a colleague: what changed and where.
6. Log a `review` entry per thread: the point, the decision, the commit.

Run the app and take new screenshots only when a thread asks for proof or the developer wants them (verify skill,
UI test agent).

## Close-out

### Refresh the description

When threads are resolved: rewrite `pr.md` from the final diff and the whole storyline, so it describes the final
behaviour, not the review history. Replace screenshots whose behaviour changed. Show it, and on approval
`ADO pr update <pr> --description-file <pr.md>`.

### Approvals and completion

Repo policy needs at least two approving reviewers; independent human judgement is the control.
1. **Count**: `ADO pr show <pr>` and `ADO pr checks <pr>`. Report `approvals n/2` and who is missing.
2. **Short of approvals**: propose reviewers to add (`ADO pr reviewer <pr> --reviewer <email>` on approval), then stop.
3. **The developer's own vote**: show what they attest to (description, resolved threads, checks, head sha). Only on
   their explicit yes naming the PR: `ADO pr vote <pr> 10`.
4. **Complete** (hard stop): ask for the merge strategy, show
   `ADO pr complete <pr> --merge <strategy> --dry-run`, and on an explicit yes run it without `--dry-run`. It deletes
   the source branch and transitions linked work items. A policy failure goes back to step 1.

### After merge

`FLOW sync <id>` moves the item to `merged`. Then, with the developer's approval for the board changes:
- the spec Task and implementation Tasks to `Done` (`ADO update <task> --state Done`), if completion didn't;
- the work item's state per team convention (ask if unsure);
- `FLOW close <id>` shows what it removes (worktree, local branch) and archives the record; run it with `--yes` on
  the developer's approval;
- switch the main checkout to `main` and pull, and stop the app if it runs from the worktree.

Log the merge commit before closing; the archive keeps the storyline.
