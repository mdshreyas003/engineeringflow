---
name: shape
description: Start a piece of work and agree with the developer on concepts, domain, behaviour, UI and architecture before anything is planned or built. Use first, before any product code is changed, when the developer reports a bug or asks for a fix, a change or a feature, also a small one that is still without an agreement; when the developer starts, wants to think through or clarifies a story, work item, bug or idea, asks what to work on next, or when something agreed turns out to be wrong. Also connects a repo to Azure DevOps.
allowed-tools: Bash(node "${CLAUDE_PLUGIN_ROOT}/tools/flow/flow.mjs" *), PowerShell(node "${CLAUDE_PLUGIN_ROOT}/tools/flow/flow.mjs" *), Bash(node "${CLAUDE_PLUGIN_ROOT}/tools/ado/ado.mjs" mine), PowerShell(node "${CLAUDE_PLUGIN_ROOT}/tools/ado/ado.mjs" mine)
---

# Shape

The developer has to understand and agree on what gets built, because they answer for it later. Your part is to find what is
open, explain what is new, and write down what was agreed as short numbered points. Write no product code in this stage.

Done when no aspect is open and the developer has confirmed the agreement.

`FLOW` means this command, run in the product repo:

```
node "${CLAUDE_PLUGIN_ROOT}/tools/flow/flow.mjs"
```

It keeps the record of each work item. `FLOW --help` lists the commands. **Run `FLOW status` first in every stage, and work by
the rules it prints**: they differ with and without Azure DevOps.

Texts go in through a quoted heredoc in Bash (`FLOW write agreement <<'EOF'`). In PowerShell, write them with the Write tool to a
temporary file outside the repo and pass `--file <path>`: a pipe can damage special characters.

## 1. Start

- `FLOW start <id>` for a work item on the board, otherwise `FLOW start --title "<title>"` with the story on standard input.
- On a board, the start also takes the work item for the developer. For work with open questions, run `FLOW publish` as
  soon as the aspects are rated, so that no colleague starts it too. For a small clear fix, leave it: it goes out together with
  the pull request.
- If the developer names no work item and the repo is connected, show what is assigned to them (`mine`, see the end),
  recommend one, and ask which one they want.
- Read the story, the code it touches, `GLOSSARY.md` and `docs/adr/` if they exist. What you can find out yourself is not a
  question.
- If the story holds two goals that are each useful alone, propose two work items and continue with the first.

## 2. Rate the five aspects

| Aspect | What has to be clear |
|---|---|
| concepts | The ideas and terms behind the story, and what they mean here |
| domain | The rules that are always true in this business |
| behaviour | The normal case, nothing there yet, wrong input, a failure halfway, two people at once, who may do it |
| ui | What the user sees and does: see [ui.md](./ui.md) |
| architecture | Where it belongs, what it changes for others: data, contracts, dependencies, existing records |

Give each one the level that fits this story:

| Level | When | What you do |
|---|---|---|
| `known` | Any developer knows it, or the code settles it | State it in one line. Ask nothing. |
| `agree` | There is a real choice | Ask, with a recommendation |
| `research` | You or the developer would have to guess | Look it up, explain it, let the developer explain it back |
| `none` | The story doesn't touch it | Nothing |

Record them with `FLOW aspects ...` and show them in one line each, so that the developer can say "I don't know that one" or
"skip it". Their rating wins. If they already know what you rated `research`, record that in their words with
`FLOW settle <aspect> --explained "..."`. Rate honestly: a story in which everything is `known` needs one confirmation and no
questions.

## 3. Settle what is open

**Agree.** Ask up to four questions at a time, the most decisive first. Each one says what is undecided, what difference it makes
in practice, the options, and which one you would take and why. If an answer contradicts the code or an earlier decision, show
where. "You decide" is an answer: take your recommendation and mark the point `(assumed)`.

**Research.** Read the code, the documents in the repo and good sources. Then explain it in plain words, with one example from
this product, and say what is certain and what isn't. Before you state a rule as always true, look for a case that breaks it: the
developer can't notice your mistake here. For concepts and domain, ask the developer to say it back in their own
words, as they would to a colleague. If something is off, correct that part and try again. This is the point of the
stage, not a test. Record their words: `FLOW settle domain --explained "..."`. If they'd rather go on without it, record that
in their words.

When words don't settle something, show it: a rough mock or a few lines that run, outside the product code, thrown away
afterwards. After each settled aspect: `FLOW settle <aspect>`.

## 4. Write the agreement

```markdown
# <title>
**Goal:** <who can do what, that they can't do now>

**Left out:** <what someone could expect, but won't get>

## Concepts and domain
- D-1: <a term and what it means here, or a rule that is always true>
- D-2 (assumed): <a point that nobody confirmed>

## Behaviour
- B-1: Given <situation>, when <action>, then <result that can be seen>

## UI
| Point | Where and when | What the user sees or does |
|---|---|---|
| UI-1 | Orders, none yet | text "No orders yet", no table |

## Architecture
- A-1: <decision>, because <reason>. Turned down: <option>, because <reason>.
```

- One point, one thing that can be checked. "Works correctly" can't be; "shows 'No orders yet'" can.
- Only what this work needs. Three good points are better than ten obvious ones. Leave out a section without points.
- Keep the numbers. Everything after this stage refers to them.
- Every decision gets a number, also in Architecture. What has none is not built, not checked and not shown to the reviewer.

Save it with `FLOW write agreement`. Then show the saved text word for word and ask the developer to confirm or correct it: the
numbered points stand in the pull request later.

**What outlives this work item belongs in the repo**, where the team and the next session find it: a term used in a
special way as one line in `GLOSSARY.md`, a decision that later work has to follow as a page in `docs/adr/` (situation,
decision, what was turned down, what follows). Propose which ones. After a yes, create the work item's branch as in
`engineeringflow:build`, part 1, and commit them there.

## 5. Go on

After the confirmation: `FLOW stage plan`, then `engineeringflow:plan`. If it is one small piece that can be built and reviewed
in one go: `FLOW stage build`, then `engineeringflow:build`.

## When something agreed turns out to be wrong

It can happen in any stage. Then:

1. Ask about the content, not about the process: "Hide closed orders by default?", with your recommendation. If you say what it
   costs: the changed point gets a new ticket and a new check, and a done ticket stays as it is.
2. Take the current text (`FLOW read agreement`), change only the affected points, and save it with
   `--because "<what turned out to be wrong>"`. If only the words get better and every test and check would come out the same,
   use `--wording <ids>` instead. To drop a point, mark its line `(withdrawn)`. If points change for different reasons, save once
   per reason.
3. The answer lists what has to be done again: which tickets and checks. Only that. Everything else stays valid.
4. After their yes: if the answer asks for a new ticket, `FLOW stage plan`, add the ticket, then `FLOW stage build`. Otherwise
   `FLOW stage build`.
5. With Azure DevOps, set the ticket to doing and run `FLOW publish` before you build. The team then sees the new spec, and an
   open pull request goes back to draft, so that nobody merges the old version meanwhile.

If the same point changes for the third time, its aspect opens again: the idea behind it isn't clear yet, so research it.

## Connecting Azure DevOps

It is optional, once per repo, and only when the developer wants it: `FLOW connect`. It reads the board's own states and asks
for nothing. If the sign-in fails, ask the developer to run `az login`, or to set `AZURE_DEVOPS_PAT` (Work Items read and
write, Code read and write, Build read) in their user environment and restart. Never ask for the token in chat. If the answer
names a wrong state or type, correct it with the options in `FLOW --help`.

For what `FLOW` doesn't do, use `node "${CLAUDE_PLUGIN_ROOT}/tools/ado/ado.mjs"`: `mine` lists what is assigned to the
developer, `create` makes a work item for a new idea, and `--help` shows the rest. Every write there asks for approval too; show
the text first and wait for a yes, because that question doesn't contain it.
