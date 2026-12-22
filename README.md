# engineeringflow

## Start here for Codex on Windows

Keep this checkout next to your product repo. Open PowerShell **in the product repo**.
Use Node 18+ and an existing ADO login (see Setup for credentials). No Claude plugin or npm install required.

```powershell
$ef = (Resolve-Path ..\engineeringflow\flow.ps1).Path
& $ef bugs            # bugs among your first 200 open project items
& $ef start 123       # replace 123 with your ID, reads ADO and saves local context
& $ef show 123        # resume here, including after restarting Codex
& $ef status          # local records for this repo
```

Set $ef again in each new terminal. For a different folder layout use the absolute path to flow.ps1.
Open Codex in the same product repo and give it this prompt with your ID and launcher path.

> Run flow.ps1 show 123 and read the saved context. Summarize the repro, expected result and smallest
> regression test. Ask me to confirm unclear behavior. After I approve the plan, reproduce the failure,
> make the smallest fix and rerun the test and related suite. For UI bugs check the interaction in both
> directions and verify unrelated controls still work. Record actual results with flow.ps1 log 123
> --kind test --text "result". Report anything untested. Ask before stage approvals, pushes or ADO writes.

The CLI records stages locally. Codex does not automatically run Claude skills or hooks.
Use `& $ef approve 123` only after reviewing the current stage. It advances one stage locally.
For the full Claude workflow and optional project configuration see below.

The DDQM developer's flow on Azure DevOps, from an assigned Story, PBI or Bug to a merged pull request. Progress is
tracked on the developer's machine, every step forward is the developer's approval, and nothing reaches Azure DevOps
until they say so. The PR description is written from the developer's own storyline.

## Scope

**In scope**
- One work item's lifecycle on a developer machine: intake, technical spec, build, manual verification, PR, review,
  close-out, with an approval gate at each step.
- A central local record per work item, outside every branch, so work items run in parallel and any session can resume.
- Azure Boards and pull requests from Claude Code: read, create, link, comment, deliver, review.
- Independent review and UI-test subagents for the verification step.
- Guarding and logging the outward actions an agent takes.

**Out of scope**
- Matt Pocock's skills themselves (`/grill-with-docs`, `/tdd`, `/code-review`, `/pr`, `/prototype`, ...). They come
  from the `mattpocock-skills` plugin, a declared dependency; this plugin runs them inside its stages.
- The repo's own configuration: `docs/agents/` (tracker, tags, domain docs), `GLOSSARY.md`, `docs/adr/`,
  `.claude/engineeringflow.json` (worktree and verify settings).
- Building and running the app (`.devcontainer/`) and the product playbooks (`.claude/product-interaction/`).
- Pipelines, releases, wikis, and anything else in Azure DevOps outside Boards and pull requests.

## The flow

| Stage | What happens | Skill | Leaves the machine on approval |
|---|---|---|---|
| intake | read the work item, agree on what it asks | `/engineeringflow:start` | nothing |
| spec | shape it (`/grill-with-docs`), write the technical spec, plan Tasks | `engineeringflow:spec` | the spec Task (tag `spec`) and new Tasks |
| build | implement test-first in the item's worktree, commit locally | `engineeringflow:build` | nothing |
| verify | the developer runs the app and tests by hand; optional reviewer and UI-test agents | `engineeringflow:verify` | nothing |
| pr | write the PR description from the storyline, with screenshots | `engineeringflow:ado-delivery` | push and PR |
| review | answer comments, change code or spec | `engineeringflow:ado-delivery` | each push and reply batch |
| merged | close locally: archive, remove worktree and branch | `engineeringflow:ado-delivery` | board state changes |

Say **"next"** in any session (`engineeringflow:next`) to resume a work item where it stands. **`/engineeringflow:status`**
shows everything in progress, syncs with Azure DevOps and tidies up.

### Where things live

| What | Where |
|---|---|
| PM's spec | the Story/PBI/Bug description (never edited) |
| Developer's spec | child Task `SPEC: <title>`, tagged `spec` |
| Implementation Tasks | new child Tasks, blocking edges as Predecessor links |
| Code, tests, ADRs, glossary | the item's worktree `.worktrees/<id>-<slug>` on branch `wi/<id>-<slug>` |
| Local record | `~/.engineeringflow/<repo>/items/<id>/` (override: `ENGINEERINGFLOW_HOME`) |

The local record holds `state.json` (stage, approvals, ids), `context.md` (the work item as fetched), `spec.md`,
`journal.md` (the storyline), `verify.md`, `pr.md` and `screenshots/`. It is never committed, survives branch
switches, and is shared by every session and worktree. Closing archives it to `archive/<id>-<date>/`.

## Spec corpus

Each repository can commit a small, team-shareable corpus under `.engineering/`. It is the durable side of the
developer's local record: capabilities, one immutable change spec per work item, and ADRs.

```
.engineering/
  config.json                 optional
  policy.json                 optional gate/risk policy (read and passed through)
  glossary.md
  adr/<NNNN-slug>.md
  specs/capabilities/<area>.md
  specs/changes/<workitem-id>-<slug>.md
  .index/                     generated locally; add to .gitignore
```

Documents start with a small YAML-ish front matter block (`key: value`, `key: [a, b]`, quoted strings, booleans and
numbers; multiline values are not supported):

| Kind | Status | Required fields (besides `kind`, `status`, `id`, `title`, `area`) | Used for |
|---|---|---|---|
| `capability` | `active`, `retired` | active: `owner`, `last_verified`, non-empty `requirements` | requirements (`REQ-<AREA>-<NNN>`), invariants, `decisions`, `symbols`, `tests`, supersession |
| `change` | `draft`, `approved`, `shipped`, `superseded`, `abandoned` | `work_item`, `risk` (`low`, `medium`, `high`) | one per work item; `requirements`, `new_requirements`, `decisions`, `symbols`, `tests`, `tags`, `pr`, `verified_at` |
| `adr` | `accepted`, `superseded`, `deprecated` | `date` | decisions, supersession, area |

A change spec has `## Problem`, `## Change`, `## Acceptance criteria`, `## Decisions` and `## Verification` sections.
`decisions`, `supersedes` and `superseded_by` are relative Markdown links to other corpus files (from
`.engineering/specs/...`, an ADR is `../../adr/0001-...md`). `templates/` has a starting point for each kind.

Lifecycle rules are enforced by `flow spec lint`: ids are unique, links resolve and supersession is symmetric;
shipped changes need tests, symbols, acceptance criteria, no `TODO` markers and a PR or `verified_at`; active
capabilities need an owner, `last_verified` and requirements. A shipped change without the `internal` or `docs-only`
tag must be accompanied by a capability doc sharing its area, so shipping code cannot leave the capability stale.

```powershell
node tools/flow/flow.mjs index --root <repo> [--full]     # build .engineering/.index
node tools/flow/flow.mjs find "snapshot reader" --area payments --kind change
node tools/flow/flow.mjs context --item 42 --stage build --bytes 8000
node tools/flow/flow.mjs spec lint --changed-files changed.txt
node tools/flow/flow.mjs promote 42 --write --note "these are my decisions"
node tools/flow/flow.mjs serve --port 0                  # read-only http://127.0.0.1:<port>
```

`find` builds the index when it is missing and returns ranked results with provenance (path, heading, line and why
included), using BM25 over requirement ids and symbols first, then prose, then status/recency/area weights. `context`
returns a stage-scoped pack (`intake`, `spec`, `build`, `verify`, `pr`, `review`) bounded by `--bytes`, with the omitted
documents listed; packs are cached under `.engineering/.index/packs/`. `promote` is a dry run unless `--write` is
given, and `--write` needs `--note` in the developer's own words. `serve` is read-only: only GET/HEAD, an in-memory
index, and no writes to the repository.

## What's inside

```
engineeringflow/
├── .claude-plugin/plugin.json   manifest; depends on mattpocock-skills@claude-plugins-official
├── RULES.md                     the rules every stage follows: record, gates, worktree, storyline
├── skills/
│   ├── start/                   pick a work item, intake (user-invoked)
│   ├── spec/  build/  verify/   one skill per stage
│   ├── ado-delivery/            pr, review, close-out
│   ├── next/                    router: resumes any work item at its stage
│   └── status/                  overview, sync, tidy up (user-invoked)
├── agents/
│   ├── reviewer.md              independent, read-only review against the spec and AGENTS.md
│   └── ui-tester.md             drives the app through the UI checks, takes screenshots
├── tools/
│   ├── flow/flow.mjs            the local record: stages, approvals, journal, worktrees, verify, close, clean
│   ├── specs/                   corpus parsing, index/search, context, lint, promote and the read-only server
│   └── ado/ado.mjs              Azure DevOps: Boards commands, and `pr` for pull requests
├── templates/                   capability, change and ADR templates
├── hooks/                       guard (asks before PR completion, approving votes, force-push) and audit log
├── tests/                       node --test
└── package.json                 private; scripts for tests and spec lint
```

Node 18+ with the standard library only: no `npm install`, no Azure CLI needed.

## The tools

```powershell
node .claude/plugins/engineeringflow/tools/flow/flow.mjs --help
node .claude/plugins/engineeringflow/tools/ado/ado.mjs --help
```

**flow**: `status`, `show <id>`, `sync`, `start <id>`, `approve <id> --note`, `move <id> <stage> --reason`,
`log <id> --kind`, `set <id>`, `worktree <id>`, `verify <id>`, `storyline <id>`, `close <id>`, `clean`, plus the
spec corpus commands `index`, `find`, `context`, `spec lint` (alias `lint`), `promote` and `serve`.
`close` and `clean` are dry runs until `--yes`; `promote` is a dry run until `--write --note`.

**ado**: reads the organization, project and repository from the git remote and prints JSON. Bodies are Markdown.
`--dry-run` shows any write without sending it.

| Boards | Pull requests (`ado.mjs pr ...`) |
|---|---|
| `check`, `me` | `list [--mine] [--status] [--search]` |
| `show <id>... [--md --out <file>]`, `comments <id>` | `show <pr>`, `checks <pr>`, `threads <pr> [--all]` |
| `mine`, `query --wiql "..."` | `create --source <branch> --title ... --work-item <id>` |
| `children <id>`, `frontier <id> [--skip-tag spec]` | `update <pr>`, `comment <pr>`, `reply <pr> <thread>` |
| `create --type <t> --title ... [--parent] [--blocked-by]...` | `thread-status <pr> <thread> <status>` |
| `update <id> [--state] [--assign me] [--add-tag] [--field k=v]` | `reviewer <pr> --reviewer <email>`, `attach <pr> <file>` |
| `comment <id>`, `link <id>`, `unlink <id>` | `vote <pr> <n>`, `complete <pr> --merge <strategy>` (gated) |

## Setup

1. **Credentials.** A PAT with Work Items (read & write), Code (read & write) and Build (read) in your user
   environment as `AZURE_DEVOPS_PAT`; restart Claude Code. A signed-in Azure CLI works instead.
2. **Install.** `.claude/settings.json` declares this folder as the `ddqm` marketplace and enables
   `engineeringflow@ddqm`; Claude Code offers to install it when you trust the folder, or run
   `claude plugin install engineeringflow@ddqm --scope project`. This also installs `mattpocock-skills`.
3. **Repo config.** `.claude/engineeringflow.json`: base branch, worktree folder, files to copy into a new worktree
   (git-ignored ones the build needs), and the `verify` command. For DDQM, verify runs the build and tests in the dev
   container, in the worktree's folder.
4. **Check.** `ado.mjs check` prints `"ok": true`; `flow.mjs status` prints an empty list.

The audit log goes to `~/.claude/engineeringflow/audit.log` (override: `ENGINEERINGFLOW_AUDIT_DIR`).

## Changing it

- Tests: `node --test .claude/plugins/engineeringflow/tests/` (or `npm test`). New behaviour in the tools or hooks gets a test.
- Spec corpus: `npm run lint:specs` validates the repository's `.engineering/` (harmless when absent).
- Keep the tools general: `ado` mirrors Azure DevOps concepts, `flow` mirrors the lifecycle. Process belongs in the
  skills and RULES.md, repo specifics in `.claude/engineeringflow.json` and `docs/agents/`.
- A skill or hook change needs the developer's yes first (`AGENTS.md`).
- Bump `version` in `.claude-plugin/plugin.json`, then `claude plugin validate .claude/plugins/engineeringflow`.
