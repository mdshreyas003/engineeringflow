---
name: start
description: Pick a Story, PBI or Bug to work on, open its local record and agree with the developer on what it asks (the intake stage).
disable-model-invocation: true
---

# Start

From "what should I work on?" to an agreed understanding of one work item. Ends at the first approval.

`FLOW` means `node "${CLAUDE_PLUGIN_ROOT}/tools/flow/flow.mjs"` and `ADO` means
`node "${CLAUDE_PLUGIN_ROOT}/tools/ado/ado.mjs"`, both run from the repository root. Read
`${CLAUDE_PLUGIN_ROOT}/RULES.md` before the first step: it holds the rules every stage follows.

## 1. Check

Run `ADO check`. Done when it prints `"ok": true`. On an auth failure, ask the developer to set `AZURE_DEVOPS_PAT`
(Work Items read & write, Code read & write, Build read) in their user environment and restart; never ask for the
PAT in chat.

## 2. Pick

If the developer named an id, use it. Otherwise run `ADO mine` and `FLOW status`, and ask with AskUserQuestion: up to
three open items as options (`id · type · title`), items already in progress first, marked with their stage. Done when
the developer names one id.

If `FLOW status` already has that id past intake, don't restart it: hand over to `engineeringflow:next`.

## 3. Open the record

Run `FLOW start <id>`. It writes the work item, its parents and comments to `context.md` in the item's folder
(outside the repo) and starts the storyline. Read `context.md`.

## 4. Intake

Done when the developer approves your understanding.

Tell the developer, in their terms and the glossary's (`GLOSSARY.md`):
- what the work item asks, and why (the parents give the product intent);
- the acceptance criteria, or that there are none;
- what you don't know yet: open questions, ambiguities, conflicting comments, ADRs in `docs/adr/` it touches.

Log the summary: `FLOW log <id> --kind note --file <summary.md>`. Then ask whether this is right. Corrections go into
the storyline as the developer's own words (`--kind decision`). On their approval: `FLOW approve <id> --note "<their words>"`.

Continue with the spec stage in this session (`engineeringflow:spec`): the shaping, spec and Tasks build on the same
thinking, so don't clear context before the spec is approved.
