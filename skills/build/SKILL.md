---
name: build
description: Build a ticket or a small agreed fix test-first, have it reviewed by an agent that hasn't seen the conversation, let the developer try it, and commit it locally. Use when the work is agreed and the developer wants it, the next ticket or a review finding built, wants to continue a work item, or asks where one stands, also by its bare number ("continue with 12", "where are we with 12?").
allowed-tools: Bash(node "${CLAUDE_PLUGIN_ROOT}/tools/flow/flow.mjs" *), PowerShell(node "${CLAUDE_PLUGIN_ROOT}/tools/flow/flow.mjs" *)
---

# Build

Done when each point of the ticket is built and tested, the review has no open finding, the developer has tried it, and the
work is committed locally.

`FLOW` means `node "${CLAUDE_PLUGIN_ROOT}/tools/flow/flow.mjs"`, run in the product repo. Run `FLOW status` first and work by the
rules it prints. If the work item has no agreement yet, use `engineeringflow:shape` first, also for a bug: for a clear one that
takes a few points and one confirmation. Texts go in through a quoted heredoc in Bash.
In PowerShell, write them with the Write tool to a temporary file outside the repo and pass `--file <path>`: a pipe can damage
special characters.

## 1. Pick up

1. Take what `FLOW status` names as next, and read the agreement and the ticket (`FLOW read agreement`, `FLOW read T1`).
2. Be on the work item's branch, one for all its tickets. If it doesn't exist: `git fetch origin`, then
   `git switch -c wi/<id>-<short-name> --no-track origin/<base>`. Use the repo's own naming if its rules prescribe one.
3. `FLOW ticket T1 --state doing`, as a command of its own. If it refuses, settle the reason before you build. With Azure DevOps
   it also says what others changed or commented meanwhile: tell the developer before you build on it. `FLOW publish` shows the
   team that the ticket is taken, together with closing the one before it. Small work without tickets skips that; it is claimed
   with the pull request.

## 2. Build it, one point at a time

1. Write one test for the point, where a caller would notice the difference: an endpoint, a public method, a rendered
   component. Follow the style of the tests that are there.
2. Run it and see it fail for the reason you expect. If it passes at once, the code was there before the test: break the line that
   it should protect, see it fail, and put the line back. Say in the hand-over which points were tested that way.
3. Write the least code that makes it pass, and run the tests around it.
4. Tidy up while they are green. Then take the next point.

- The expected value comes from the agreement, never from what the code returns.
- Let the test run through the real code. Use a stand-in only for what is slow, costs money or answers differently each time.
- For a bug, the first test reproduces it. For a merge or a rename there is nothing to test first; the existing tests decide.
- What can't be tested automatically is checked by hand: write down the steps and what one should see.

**When the code shows that the agreement is wrong or silent, stop.** Tell the developer what you found and what you would do.
The agreement changes first (last part of `engineeringflow:shape`), then the code. When the ticket is too big or its order is
wrong, change the tickets (`engineeringflow:plan`).

## 3. Review

Run the repo's build and full test suite, and commit. With Azure DevOps, end the subject with `#<number on the board>` of the
ticket, or of the work item if it has no tickets. Without a board leave it out: the number would point to something else in the
repo's own tracker.

Then start a subagent that knows nothing of this conversation. Give it the output of `FLOW read agreement` and `FLOW read T1`
word for word, not your summary, the repo's rules (`CLAUDE.md`, `AGENTS.md`, contribution guide), and the command that shows
the change of this ticket. Tell it to change nothing, and to stop only processes that it started itself, by their id and never by
name: other programs of the developer have the same name. Ask it:

1. What breaks: for a caller, for existing data, on the unhappy path?
2. For each point this ticket covers: which code meets it, and which test would fail without that code?
3. Which changed file did this work not need?
4. Where does the change go against the repo's own rules?
5. Which general statement in the agreement, the glossary or a decision is not true? Give the case that breaks it.

It gives the file, the line, and a case in which it goes wrong. Check each finding yourself and record it:

```
FLOW finding add --from review --touches B-1 <<'EOF'
<file:line, and the case in which it goes wrong>
EOF
FLOW finding F1 --fixed "<what changed>"      (or --declined "<why not>")
```

Fix the real ones, with a test where one was missing. A sentence in the agreement that is only worded badly you correct yourself
(`--wording`) and mention in one line; it is not a decision. When you fixed something that mattered, have the fix reviewed too.

## 4. Hand over

```markdown
**Works now:** <one or two sentences>
**Checked:** B-1 by <test>
**Tested after the code:** <points whose test passed at once, or leave the line out>
**Please try:** UI-1: <steps, and what you should see>
**Review:** 3 findings: 2 fixed, 1 turned down because <reason>
```

- Record a result for each point that is complete now, so that nobody is asked for it again:
  `FLOW result B-1 pass --how "<test>"`, and for what the developer tried, what they saw.
- If they say it isn't right: a wrong agreement goes back to shape, wrong code is fixed here.
- When they accept it: `FLOW ticket T1 --state done`. Take the next ticket. With Azure DevOps, set it to doing and
  run `FLOW publish`; the last ticket goes out together with the pull request.

Asked for all tickets at once? Take them one after the other with every step of parts 1 to 3, also `--state doing`. Stop when a
question comes up that the agreement doesn't answer, or when others changed something that matters. The board shows these tickets
only with the next publish: say so once, in case a colleague could pick one up.

When nothing is left: `FLOW stage deliver`, then `engineeringflow:deliver`.

## Fixing a finding

A failed check, a red build, a merge conflict or a defect that a reviewer found is a finding, not a ticket:

1. `FLOW finding add --from <check|ci|merge|comment> --touches <points>` with the text as above, and the number of the comment in
   `--thread`.
2. Fix it as in part 2, starting with a test that shows the defect, and commit it. Have it reviewed as in part 3 unless it is
   trivial.
3. `FLOW finding F1 --fixed "<what changed, commit>" --touches <every point the fix can affect>`. Their checks become outdated
   and are repeated. Be honest here: this is what keeps a fix from breaking something that was already checked.
