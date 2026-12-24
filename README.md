# engineeringflow

engineeringflow is a Claude Code plugin that takes a story to a merged pull request in four stages. The developer agrees on
what gets built before the agent writes any code, and every agreed point comes back in the pull request with its proof.

It works on its own. If your team uses Azure DevOps, it can keep the story, the spec, the tickets and the pull request there.

**[Read the guide](docs/guide.md)**: how to use it, what happens at each step, what is inside, and how to present it to a team.

## The four stages

| Stage | You say | You decide | It leaves |
|---|---|---|---|
| **Shape** | "shape work item 123", or tell the story | "This is what we mean" | The agreement: short numbered points |
| **Plan** | "plan it" | "Build it in this order" | Tickets that can each be checked alone |
| **Build** | "build the next ticket" | "This works" | Tested, reviewed local commits |
| **Deliver** | "deliver this" | "Send this", "merge it" | A merged pull request with a result for every point |

A small fix goes from Shape straight to Build and needs three decisions: confirm it, try it, merge it.

## The idea

1. **Agree first, as deep as needed.** What every developer knows is only stated. What is new is researched, explained, and
   explained back by the developer.
2. **Every agreed point has a number.** The ticket covers it, the test proves it, and the pull request shows its result.
3. **Going back is cheap.** When a point changes, only the tickets and checks linked to it are done again.
4. **You approve what is sent.** You are asked before a push, a merge and everything that is written to Azure DevOps, and you see
   the texts.

## Install

You need Claude Code, Node 18 or later, and git.

```
claude plugin marketplace add https://github.com/mdshreyas003/engineeringflow
claude plugin install engineeringflow@engineeringflow
```

Restart Claude Code, open a repo, type `/engineeringflow:shape` and tell it your story. Azure DevOps is optional: see
[the guide](docs/guide.md#3-set-it-up).

## Verify it

In a clone of this repo: `npm test`. The tests need no network, so they don't prove a call to the live Azure DevOps service. The
flow has not been run against it yet; try it on a test work item first.

## Documents

| Document | For whom |
|---|---|
| [docs/guide.md](docs/guide.md) | Everyone. It is complete on its own. |
| [docs/flow-model.md](docs/flow-model.md) | Whoever changes the plugin: the exact rules, states and formats |
