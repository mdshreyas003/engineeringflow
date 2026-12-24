# The engineeringflow guide

This is the one document to read, and the one to share. It explains what the plugin does, why each part exists, how to use it from
the first story to the merge, and what to do when something goes wrong. You don't need to know anything about it yet.

| If you want to | Read |
|---|---|
| Understand it in five minutes | [1. In short](#1-in-short) and [2. The words you need](#2-the-words-you-need) |
| Start using it | [3. Set it up](#3-set-it-up) and [4. One story from start to finish](#4-one-story-from-start-to-finish) |
| Understand each stage | [5. The four stages in detail](#5-the-four-stages-in-detail) |
| Know what happens when plans change | [6. Going back](#6-going-back) |
| Know what is sent, and when you are asked | [7. Approvals](#7-approvals) and [8. With or without Azure DevOps](#8-with-or-without-azure-devops) |
| Look something up | [9. How to do things](#9-how-to-do-things) and [10. When something goes wrong](#10-when-something-goes-wrong) |
| Know what is inside, or change it | [11. What is inside](#11-what-is-inside) and [12. Change it](#12-change-it) |
| Present it to others | [14. Explain it to your team](#14-explain-it-to-your-team) |

## 1. In short

engineeringflow is a plugin for Claude Code. It takes a story to a merged pull request in four stages:

```mermaid
flowchart LR
  A([Story]) --> S[<b>Shape</b><br/>agree what is meant]
  S --> P[<b>Plan</b><br/>cut it into tickets]
  P --> B[<b>Build</b><br/>test, code, review, try]
  B --> D[<b>Deliver</b><br/>prove, pull request, merge]
  D --> Z([Merged])
  S -. small fix .-> B
```

**The problem it solves.** A coding agent writes code quickly. What goes wrong is around the code:

| What goes wrong | What the plugin does about it |
|---|---|
| The agent guesses where nobody had decided | You agree on short numbered points before any code is written |
| You approve something you don't fully understand | What is new to you is researched, explained, and explained back by you |
| "It works" has no proof | Every agreed point has a result in the pull request |
| A late correction means starting over | Only what depends on the changed point is done again |
| The agent acts under your name | You are asked before a push, a merge and anything written to Azure DevOps, and you see the text |

**The main idea is one thread that never breaks:** a point is agreed once, a ticket covers it, a test proves it, and the pull
request shows its result.

## 2. The words you need

| Word | Meaning |
|---|---|
| **Story** | Who needs what, and why. It comes from you or from a work item. |
| **Work item** | One piece of work that goes through the four stages: a story, a bug or a task |
| **Aspect** | One of five things to be clear about: concepts, domain, behaviour, UI, architecture |
| **Point** | One agreed fact with a number: `D-1` (concept or domain), `B-1` (behaviour), `UI-1` (user interface), `A-1` (architecture) |
| **Agreement** | All points of a work item, with its goal and what is left out. On the board it is called the **spec**. |
| **Revision** | A point whose meaning changed: `B-1` becomes `B-1 r2` |
| **Ticket** | A part of the work that can be built and checked by itself: `T1`, `T2` |
| **Finding** | Something wrong in the code, found by a review, a check, the build server or a colleague: `F1` |
| **Result** | What came out when a point was checked: pass, fail, or not checked with a reason you accept |
| **Outdated** | A result that no longer counts, because the point or the code behind it changed |
| **Guard** | The part of the plugin that makes Claude Code ask you before something is sent. Its questions start with `engineeringflow guard:`. |
| **Workspace** | The plugin's own folder in your user folder. You never have to open it. |

## 3. Set it up

**You need** Claude Code, Node 18 or later, and git.

```
claude plugin marketplace add <address of the plugin's repo>
claude plugin install engineeringflow@engineeringflow
```

The address is a git URL or a local folder. If you don't have it, ask the person who gave you this guide. Then restart Claude Code
and type `/engineeringflow`: the four stages have to appear in the list. That is all for using it on its own.

**With Azure DevOps** (optional):

1. Sign in with `az login`, or set `AZURE_DEVOPS_PAT` in your user environment (Work Items read and write, Code read and write,
   Build read).
2. Open the repo in Claude Code and say "connect to Azure DevOps", once per repo.

The project is read from the git remote if the repo is on dev.azure.com or visualstudio.com. If only the board is there and the
code is somewhere else, set `ADO_ORG` (the full URL) and `ADO_PROJECT` for this repo; you then open and merge the pull request
yourself. Don't set them for all repos, because they win over the git remote.

| Later | Command |
|---|---|
| Get a new version | `claude plugin marketplace update engineeringflow`, then `claude plugin update engineeringflow@engineeringflow`, then restart |
| Switch it off for a while | `claude plugin disable engineeringflow@engineeringflow` |
| Remove it | `claude plugin uninstall engineeringflow@engineeringflow` |

**Your first story:** take a small, real one. Type `/engineeringflow:shape` and tell the agent what you want.

## 4. One story from start to finish

The story: *"As a planner I want to see only open orders, so that I find my work faster."* The outputs below are what the plugin
really prints, here with Azure DevOps. Without it the steps are the same, and [chapter 8](#8-with-or-without-azure-devops) shows
the differences.

**You say:** "Shape work item 100."

**1. Shape.** The agent reads the story and the code, and says how clear each aspect is. Four are clear. One isn't: when is an
order "closed"? This will take a while, so Claude Code first asks whether the work item may be set in progress and assigned to
you. Then the agent asks its question, recommends an answer, and you decide: when its invoice was sent. It shows the agreement:

```markdown
**Goal:** Planners see only the orders they still have to work on.

**Left out:** The order export stays as it is.

## Concepts and domain
- D-1: An order is closed when its invoice was sent.

## Behaviour
- B-1: Given a closed order, when the order list opens, then the order is not in it.

## UI
| Point | Where and when | What the user sees or does |
|---|---|---|
| UI-1 | Order list, no open orders | text "No open orders", no table |
```

**You decide:** "Yes, that's what we mean."

**2. Plan.** "Plan it." The agent makes two tickets, and Claude Code asks you:

```text
for work item 100 "Planners see only open orders", this sends: the spec; new ticket T1 "Hide closed orders";
T1 in progress, assigned to you; new ticket T2 "Say when nothing is open".
```

Below that you see the full text of the spec and both tickets. **You decide:** yes, and it goes to the board. No, and nothing is
sent.

**3. Build.** "Build the next ticket." The agent writes a test for `B-1`, sees it fail, writes the code, and sees it pass. A
second agent that knows nothing of your conversation reviews the change. Then you get a short hand-over with what to try.
**You decide:** "Works." Claude Code asks once more before the board shows T1 as done and T2 as started. The second ticket goes
the same way. Now every point has a result:

```text
D-1: An order is closed when its invoice was sent. · pass
B-1: Given a closed order, when the order list opens, then the order is not in it. · pass
UI-1: Order list, no open orders → text "No open orders", no table · pass
T1 done    Hide closed orders #102 · covers D-1, B-1
T2 done    Say when nothing is open #103 · covers UI-1 · after T1
```

**4. Deliver.** "Deliver this." The agent checks what is still unproven, writes the pull request, and you are asked again, with
the whole text. It ends with the proof:

| Point | Result | How |
|---|---|---|
| D-1 | pass | `OrderListTests.HidesClosed` |
| B-1 | pass | `OrderListTests.HidesClosed` |
| UI-1 | pass | tried by hand: text shown, also after a reload |

**5. A reviewer objects:** "Planners still correct an order on the day it is closed." The agreement was wrong, not the code. The
agent proposes a new wording, and after your yes the plugin works out what that means:

```text
B-1 changed (r2)
back in shape
needs a new ticket: B-1 r2
to be checked again: B-1 r2
```

`D-1` and `UI-1` stay valid. The pull request goes back to draft, so that nobody merges the old version. One new ticket is
built, one point is checked again, and the pull request is ready for review.

**6. Merge.** "Merge it, squash." One last question. Then the board is finished, the branch is gone, and the agent asks what could
have shown the mistake earlier.

## 5. The four stages in detail

### Shape: agree on what is meant

**Why:** you answer for the result later, so you have to understand it now. This stage writes no product code.

**You say:** "shape work item 123", "there is a bug: ...", "I have an idea", or `/engineeringflow:shape`.

The agent rates five aspects, each only as deep as this story needs:

| Aspect | The question behind it |
|---|---|
| Concepts | Which ideas and terms are behind this, and what do they mean here? |
| Domain | Which rules are always true in our business? |
| Behaviour | What happens normally, with nothing there, with wrong input, after a failure, with two people at once? |
| UI | What exactly does the user see and do? |
| Architecture | Where does it belong, and what does it change for others? |

| Rating | When | What happens |
|---|---|---|
| known | Every developer knows it, or the code shows it | One line, no question |
| agree | There is a real choice | You are asked, with a recommendation |
| research | You or the agent would have to guess | It is looked up, explained with an example, and for concepts and domain you say it back in your own words |
| none | The story doesn't touch it | Nothing |

**Your rating wins.** Say "I don't know that one", "I know this already" or "skip it".

**It leaves:** the agreement. A good point can be checked: "shows 'No open orders'", not "works correctly". What you didn't
confirm is marked `(assumed)`. Terms and decisions that will matter after this story go into your repo, after your yes:
`GLOSSARY.md` and `docs/adr/`.

**Done when** no aspect is open and you confirmed the text.

### Plan: cut it into tickets

**Why:** small pieces can be checked one by one, and nothing agreed gets forgotten.

**You say:** "plan it". A small fix doesn't need this stage; the work item is then its own ticket.

Each ticket delivers something that can be seen or called. What could prove the approach wrong comes first. The agent also
writes down how the work is tested.

**Done when** every point is covered by a ticket and you approved the plan. The plugin refuses to go on if a point has no ticket.

### Build: test, code, review, try

**Why:** a test that was never seen failing proves little, and an author overlooks their own mistakes.

**You say:** "build the next ticket", or "build everything".

1. **Test first.** One point, one test that fails, then the least code that makes it pass.
2. **Review.** An agent that hasn't seen your conversation gets the agreement and the change, and looks for what breaks.
3. **Fix or decline.** Each finding is checked. Real ones are fixed, the others are declined with a reason.
4. **You try it.** You get the steps and what you should see.

If the code shows that the agreement is wrong or says nothing about a case, the agent stops and asks you.

**Done when** the tests are green, no finding is open, you accepted it, and the work is committed on your computer.

### Deliver: prove, send, merge, learn

**Why:** a reviewer should see in two minutes what was agreed, what changed and how it was checked.

**You say:** "deliver this", "answer the review", "merge it".

1. **Prove.** Points without a valid result are checked. A gap is only allowed if you accept it, with a reason.
2. **Send.** The pull request says what and why, where to look, and what is needed to go live. The results are added by the
   plugin.
3. **Answer the review.** A defect is fixed. A question is answered. A comment that changes what was agreed goes back to Shape.
4. **Merge.** You choose how. It refuses while something is open, and it never bypasses a branch policy.
5. **Learn.** One look back: what was found late, and which test or rule would have caught it?

**Done when** the pull request is merged and every point has a result.

### How many decisions is that?

| Work | Your decisions |
|---|---|
| A small fix | 3: this is what we mean, this works (send it), merge it |
| A feature | The same, plus one for the plan and one per ticket, plus the story's own open questions |

With Azure DevOps, Claude Code also asks when a longer story is taken, between two tickets, when an agreed point changes, and
before answers to a review are sent.

## 6. Going back

Going back is normal. You don't have to name a stage. Say what is wrong, and the agent goes to the stage that owns it:

| What is wrong | Goes to | What is done again |
|---|---|---|
| What was agreed is wrong or missing | Shape | The changed point: its ticket, its test, its check |
| Work is missing, too big or in the wrong order | Plan | The open tickets |
| The code or a test is wrong | Build | The checks of the points that the fix touches. No new ticket. |
| Only a text is wrong | Stays | The text |

The rules behind it:

- **Only a change in meaning makes a new revision.** Better wording keeps the number and every result.
- **A done ticket is never rewritten.** It shows what was built. New work gets a new ticket.
- **Every change keeps its reason:** what it said, what it says now, and why.
- **A point that changes for the third time** opens its aspect again: the idea behind it isn't clear yet.
- **Nothing open can be skipped, but everything has an honest way out**, with a reason: withdraw a point, remove a ticket,
  decline a finding, or accept a gap.
- **You can stop at any time.** "We don't need this any more" closes the pull request, removes the open tickets and keeps the
  branch.

## 7. Approvals

The agent works freely on your computer. The **guard**, a part of the plugin, looks at every shell command and makes Claude Code
ask you before something is sent. So two different kinds of questions can appear:

| Question | From | What your yes means |
|---|---|---|
| "Is this what we mean?", "Does it work?" | The agent, in the chat | You agree with the content |
| A question that starts with `engineeringflow guard:` | Claude Code, in its own dialog | What is listed there is sent |

| What the agent wants to do | What happens |
|---|---|
| Read, edit, test, commit locally | The guard doesn't ask. Claude Code's own permission settings still apply. |
| Send to Azure DevOps | You are asked once, with a list of everything and the texts |
| `git push` | You are asked. For a normal push of your branch you see the branch and its latest commits. When history is rewritten or a branch is deleted, it says so, but look at the command to see which branch. |
| Merge | You are asked. It says that the branch is deleted on the server. |
| Write with `gh`, `az` or directly to the Azure DevOps API | You are asked |
| Merge past a branch policy | Refused |

**Sending to Azure DevOps and merging are checked twice.** The guard notes what its question showed, and the plugin sends only
that. If something changed in between, or no question was asked, nothing is sent. A plain `git push` has only the guard.

**If you say no,** nothing is sent and nothing is lost. Say what should change. A very long text is cut in the question, and it
says so. You can always answer no and ask for the text in the chat.

## 8. With or without Azure DevOps

| | On its own (default) | Connected |
|---|---|---|
| The story | You tell it | Read from the work item; you are never asked for it |
| States | Kept by the plugin | Kept on the board |
| Spec and tickets | In the workspace | Child items below the work item. A small fix has none; its points are in the pull request. |
| Pull request | You get the text and open it yourself | Raised for you |
| Review comments | You paste them and get the answers as text | Read and answered there |
| Merge | You say when it is merged | Done from Claude Code |
| You are asked before | A push | A push, and everything written to Azure DevOps |

What it does with your board:

- It changes the **state and the assignment** of your work item, and may add a comment. It doesn't change your text.
- It adds **its own child items**: one spec, and one item per ticket.
- **Colleagues come first.** It doesn't take over a work item that somebody else has, unless you say so. When a colleague takes a
  ticket, its state follows the board. When somebody changed the spec, a ticket or the pull request text, it tells you. You
  choose when an agreed point changed, or when you changed the same text too.
- You can continue a **colleague's work** if it has a spec and tickets on the board; they are read from there. Findings and
  results stay on the colleague's computer, so every point has to be checked again, also when the pull request already shows a
  result.

## 9. How to do things

You talk normally. No command has to be learned. In a new session, say "work item 123" instead of only the number; then it is
clear what you mean. To be completely sure that the flow is used, begin with `/engineeringflow:shape`, `:plan`, `:build` or
`:deliver`.

| I want to | Say |
|---|---|
| Start with a work item | "Shape work item 123" |
| Start without a board | "Shape: planners should only see open orders" |
| Know what to do next | "What should I work on?" With Azure DevOps you see what is assigned to you. |
| Get a small bug fixed | "There is a bug: ... Please fix it." You confirm a few points first. |
| Continue tomorrow, in a new session | "Continue with work item 123" |
| See where we are | "Where are we with work item 123?" |
| Understand a term first | "I don't know what that means here. Explain it." |
| Skip an explanation | "I know this", with the reason in a few words |
| Change something agreed | "Closed orders should stay for a day after all" |
| Have everything built in one go | "Build all tickets". It stops only for questions that the agreement doesn't answer. |
| Read a text before it is sent | "Show me the text first" |
| Take back what waits to be sent | "Don't send that comment" |
| Deliver a branch that was built without the plugin | "Deliver this branch". It needs a short agreement first, because without one there is nothing to prove. |
| Answer the review | "Answer the review" |
| Leave something unchecked | "We accept that, because ...". The reason is shown in the pull request. |
| Work on two items at once | One branch each. Name the number while both are on the same branch. |
| Take over a colleague's item | "Take over work item 123". You are asked before the board changes. |
| Stop the work | "We don't need work item 123 any more, because ..." |
| Begin a stopped item again | "Let's continue with work item 123 after all" |
| Go back to working without the board | "Disconnect from Azure DevOps". Items that came from the board stay connected. |

## 10. When something goes wrong

| What you see | What it means | What to do |
|---|---|---|
| The agent starts coding at once | The flow wasn't picked up | Stop it and type `/engineeringflow:shape` |
| "not ready for deliver: ..." | Something is open, and the message names it | Finish it, or use its way out from [chapter 6](#6-going-back) |
| "nothing was sent, because the developer was not asked about exactly this" | Something changed after the question, or no question was asked | The agent asks again. If it comes back every time, restart Claude Code: the guard may not be running. |
| "which work item?" | Several are open | Name the number |
| "is assigned to ... now" | A colleague took it meanwhile | Talk to them. To take over the work item, say so. |
| "changed both on the board and here" | You and somebody else changed the same text | You see both and choose one |
| "the branch has commits that are not on the remote" | The pull request or an answer would describe commits that aren't there yet | Send it together with the push |
| "at most ... fit: shorten it" | Azure DevOps allows 4000 characters in a pull request text | Ask for a shorter explanation |
| Sign-in fails | No valid sign-in for Azure DevOps | Run `az login`, or renew the token, and restart. Never paste a token into the chat. |
| Claude Code asks for permission for the plugin's own tool | Its permission ends with each of your messages | Allow it for good in that dialog. The guard still asks before something is sent. |
| A publish stopped half way | The connection broke | Say "try again". It looks at the board first and continues where it stopped. Only a comment can arrive twice; delete the extra one there. |

## 11. What is inside

**The four main parts**

| Part | Folder | What it does | Why it is there |
|---|---|---|---|
| Skills | `skills/` | Tell the agent how to work in each stage | Each stage loads only its own instructions |
| Flow tool | `tools/flow/` | Keeps the record: points, tickets, findings, results. Works out what a change makes outdated. | An agent can forget a rule. A program checks it every time. |
| Azure DevOps tool | `tools/ado/` | Reads and writes work items and pull requests | No extra packages to install |
| Guard | `hooks/` | Makes Claude Code ask before something is sent | An instruction can be overlooked. This runs on every shell command. |

They work together like this:

```mermaid
flowchart LR
  You([You]) <-->|content| Agent
  Skills -->|how to work| Agent
  Agent -->|records and asks what is next| Flow[Flow tool]
  Flow <--> WS[(Workspace)]
  Agent -->|wants to send| Guard
  Guard -->|asks, with the texts| You
  Guard -. notes what was shown .-> WS
  Flow -->|sends only what was shown| ADO[(Azure DevOps)]
```

**Every file**

| File | What it is for |
|---|---|
| `skills/shape/SKILL.md`, `ui.md` | Stage 1, and what to look at when a user interface is agreed |
| `skills/plan/SKILL.md`, `build/SKILL.md`, `deliver/SKILL.md` | Stages 2 to 4 |
| `tools/flow/flow.mjs` | The commands that the agent uses |
| `tools/flow/model.mjs` | The rules: revisions, what is outdated, when a stage is ready |
| `tools/flow/store.mjs` | The workspace, and which work item is meant |
| `tools/flow/board.mjs` | What is read from and sent to Azure DevOps for a work item |
| `tools/flow/args.mjs` | Reads the words of a command, for the tool and the guard alike |
| `tools/ado/ado.mjs`, `pr.mjs`, `lib.mjs` | Work items, pull requests, and the conversion of texts |
| `hooks/hooks.json`, `guard.mjs`, `shell.mjs` | Connects the guard to Claude Code, decides, and reads shell commands |
| `tests/`, `test-support/` | The tests, and a stand-in for Azure DevOps |
| `.claude-plugin/` | Name, version and description for Claude Code |
| `README.md`, `docs/guide.md` | The short introduction, and this guide |
| `package.json`, `.github/workflows/ci.yml` | The command `npm test`, and the tests on Linux and Windows for each push |
| `docs/flow-model.md` | The exact rules, states and formats, for everyone who changes the plugin |

**Where your data is**

| What | Where |
|---|---|
| The plugin's records | `.engineeringflow/workspace` in your user folder, one folder per repo |
| Code, tests, `GLOSSARY.md`, `docs/adr/` | Your product repo, on the branch of the work item |
| Spec, tickets, pull request | Azure DevOps, if connected |
| Sign-in | Your own `az login` or environment. The plugin doesn't store it, and sends it only to Azure DevOps. |

## 12. Change it

| You want to change | Change |
|---|---|
| Something special to your product: rules, terms, decisions | Your product repo: `CLAUDE.md`, `GLOSSARY.md`, `docs/adr/`. The plugin reads them. |
| How the agent works in a stage | `skills/<stage>/SKILL.md` |
| A rule, such as when a stage is ready | `tools/flow/model.mjs`, together with `docs/flow-model.md` |
| What needs a question | `hooks/guard.mjs` |

A mistake becomes a test first, then a fix. Before you give out a new version: `npm test`, `claude plugin validate .`, and a new
`version` in `.claude-plugin/plugin.json`.

| Test file | What it shows |
|---|---|
| `flow.test.mjs` | The rules, also with 3,000 random work items: none is finished with something outdated |
| `local.test.mjs`, `board.test.mjs` | The whole way from story to merge, alone and with the stand-in for Azure DevOps |
| `colleagues.test.mjs`, `others.test.mjs` | What happens when others change the same items, or sending stops half way |
| `guard.test.mjs` | What the guard asks, refuses and lets through |
| `ado.test.mjs`, `skills.test.mjs` | The Azure DevOps tool, and that the skills refer only to what exists |

## 13. Limits

- **Azure DevOps:** tested against a stand-in, not yet against the live service. Begin with a test work item.
- **The question dialog:** a long approval question hasn't been looked at on every screen yet.
- **The guard prevents accidents.** It is not a security boundary. It knows git push, Azure DevOps and the usual `gh` commands.
  Other ways to send something, such as `npm publish`, `docker push` or a deployment, are covered only by Claude Code's own
  permissions. It can't see inside a script file, other connectors have their own permissions, and it works in Claude Code only.
  Keep your branch policies.
- **It guides the agent, it doesn't control its thinking.** The tool enforces the order, the records and the approvals. How good a
  question or a review is still depends on the model.
- **You still read the code and try the result.**
- **Not worth it** for a change that you can make and check in a few minutes.

## 14. Explain it to your team

**In one sentence:** engineeringflow makes sure that the developer understands and agrees on what gets built, and that every
agreed point arrives in the pull request with its proof.

**What makes it different:** it teaches you the domain before it builds, and going back is cheap because it knows what depends
on what.

**A demo of ten minutes.** Prepare a small real story with one open question, and a second one that is built with tickets and
has a pull request text and a result for every point. Use Azure DevOps with a test work item if you can.

| Show | Say |
|---|---|
| "Shape: planners should only see open orders" | "It rates five aspects, and asks only about the one that isn't clear." |
| The agreement | "Three points. Everything after this refers to them." |
| "Plan it" | "Every point has a ticket. It refuses to go on if one is missing." |
| Second story: "deliver this", then answer **No** | "One question, and it shows what would be sent. I said no, so nothing was sent." |
| Second story: "Closed orders should stay for a day after all" | "One point changes. One ticket and one check are new, and the rest stays valid." |
| The pull request text | "Every agreed point, its result, and how it was checked." |

**Questions that people ask**

- **Is that a lot of questions?** Three decisions for a small fix. What everybody knows is not asked.
- **Why do I have to explain the domain back?** Because you answer for the result. It is asked only when it was new to you, and
  you can skip it.
- **Can I skip a stage?** A stage with nothing to do takes no time. What is open can't be skipped, but you can decide to leave
  it out, with a reason.
- **What does it change in our repo?** Nothing by itself. Code, tests, terms and decisions arrive on a branch, like any other
  work.
- **Do I need Azure DevOps?** No. Start without it.

**How to begin as a team:** everyone takes one small, real story through all four stages. After two or three stories, look at
what was found late. That shows which aspect to take more seriously in Shape.
