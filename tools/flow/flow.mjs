#!/usr/bin/env node
// flow: the developer's local, central record of work items in progress. Node 18+, standard library only.
// State lives outside every repository and branch, so it survives branch switches, worktrees and sessions.

import { spawnSync } from 'node:child_process';
import {
  appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, parseRemote } from '../ado/lib.mjs';
import {
  DEFAULT_CONFIG, STAGES, STAGE_INFO, approve, checkStage, fillTemplate, journalEntry, move, newState, parseDuration,
  parseJournal, planClean, slugify,
} from './flowlib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ADO = join(HERE, '..', 'ado', 'ado.mjs');

const HELP = `Usage: node <plugin>/tools/flow/flow.mjs <command> [args] [options]

The developer's local record of each work item: stage, approvals, journal (the storyline), spec draft,
verification notes and screenshots. Kept in $ENGINEERINGFLOW_HOME (default ~/.engineeringflow), never in a branch.

Stages: ${STAGES.join(' → ')}
${STAGES.map((s) => `  ${s.padEnd(8)} ${STAGE_INFO[s]}`).join('\n')}

Overview
  status [--all]                 Work items in progress (--all adds closed ones), with stage, branch, PR, worktree.
  show <id>                      State, file paths and the last journal entries of one work item.
  sync [<id>]                    Refresh PR and work item state from Azure DevOps; a completed PR moves to "merged".

Lifecycle
  start <id>                     Create the local record (or reopen it) and fetch the work item's context.
  approve <id> [--note <text>]   The developer approved the current stage: record it, move to the next one.
  move <id> <stage> --reason <t> Move to any stage without approval (e.g. review → build for a change).
  log <id> (--text <md> | --file <path|->) [--kind decision|change|test|review|note]
                                 Append to the storyline (journal.md).
  set <id> [--spec-task N] [--task N]... [--pr N] [--branch B]   Record ids created on Azure DevOps.

Workspace
  worktree <id> [--slug <s>]     Create the work item's git worktree and branch from origin/<base>.
  verify <id>                    Build and test in the work item's worktree (repo config "verify").
  storyline <id>                 Everything the PR description is written from: item, spec, journal, checks, screenshots.

Housekeeping
  close <id> [--force] [--yes]   Archive a merged work item: remove its worktree and local branch. Dry run without --yes.
  clean [--older-than 30d] [--yes]  Close merged items, list stale ones, purge old archives. Dry run without --yes.

Repo config (optional): .claude/engineeringflow.json in the main checkout
  baseBranch, branchPrefix, worktreeDir, copyIntoWorktree [paths], verify { argv [command, args...], cwd }
  verify placeholders (in each argv entry and cwd): {worktree} (absolute), {worktreeRel} (from the repo root, '/'-separated, '.' for the main checkout), {repo}.

Output: JSON on stdout; errors on stderr with exit 1.`;

// ---------- environment ----------

const now = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
const print = (v) => console.log(JSON.stringify(v, null, 2));

function git(args, cwd, { allowFail = false } = {}) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0 && !allowFail) throw new Error(`git ${args.join(' ')}: ${(r.stderr || r.stdout).trim()}`);
  return r.status === 0 ? r.stdout.trim() : null;
}

// The main checkout, also when run from inside a worktree.
function mainRepo() {
  const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], process.cwd(), { allowFail: true });
  if (!common) throw new Error('not inside a git repository');
  return dirname(common);
}

function repoContext() {
  const repo = mainRepo();
  const remote = git(['remote', 'get-url', 'origin'], repo, { allowFail: true });
  const name = (remote && parseRemote(remote)?.repository) || basename(repo);
  const home = resolve(process.env.ENGINEERINGFLOW_HOME || join(homedir(), '.engineeringflow'));
  const root = join(home, name);
  const cfgPath = join(repo, '.claude', 'engineeringflow.json');
  const config = { ...DEFAULT_CONFIG, ...(existsSync(cfgPath) ? JSON.parse(readFileSync(cfgPath, 'utf8')) : {}) };
  return { repo, name, root, items: join(root, 'items'), archive: join(root, 'archive'), config };
}

function needId(v) {
  const id = Number(v);
  if (!Number.isInteger(id) || id <= 0) throw new Error(`expected a work item id, got "${v ?? ''}"`);
  return id;
}

const itemDir = (ctx, id) => join(ctx.items, String(id));
const paths = (ctx, id) => {
  const dir = itemDir(ctx, id);
  return {
    dir,
    state: join(dir, 'state.json'),
    context: join(dir, 'context.md'),
    spec: join(dir, 'spec.md'),
    journal: join(dir, 'journal.md'),
    verify: join(dir, 'verify.md'),
    pr: join(dir, 'pr.md'),
    screenshots: join(dir, 'screenshots'),
  };
};

function load(ctx, id) {
  const p = paths(ctx, id);
  if (!existsSync(p.state)) throw new Error(`no local record for ${id}; run "start ${id}" first`);
  return JSON.parse(readFileSync(p.state, 'utf8'));
}

// Write via a temp file and rename, so a parallel reader never sees half a file.
function save(ctx, state) {
  const p = paths(ctx, state.id);
  mkdirSync(p.dir, { recursive: true });
  const tmp = `${p.state}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n');
  renameSync(tmp, p.state);
}

function journal(ctx, state, kind, text) {
  appendFileSync(paths(ctx, state.id).journal, journalEntry({ now: now(), stage: state.stage, kind, text }));
}

function ado(args) {
  const r = spawnSync(process.execPath, [ADO, ...args], { cwd: process.cwd(), encoding: 'utf8' });
  if (r.status !== 0) throw new Error((r.stderr || r.stdout).trim().replace(/^ado: /, 'Azure DevOps: '));
  return r.stdout;
}

// Uncommitted changes in a worktree, leaving out the files flow copied in itself.
let COPIED = []; // repo config copyIntoWorktree, set in main()
function worktreeInfo(state, copied = COPIED) {
  if (!state.worktree) return null;
  const exists = existsSync(state.worktree);
  const norm = (p) => p.replace(/\\/g, '/').replace(/\/$/, '');
  const own = copied.map(norm);
  const changes = exists
    ? (git(['status', '--porcelain', '--untracked-files=all'], state.worktree, { allowFail: true }) ?? '')
      .split('\n').filter(Boolean).map((l) => norm(l.slice(3).replace(/^"|"$/g, '')))
      .filter((p) => !own.some((c) => p === c || p.startsWith(`${c}/`)))
    : [];
  return { path: state.worktree, exists, dirty: changes.length > 0, changes: changes.slice(0, 20) };
}

const brief = (s) => ({
  id: s.id, type: s.type, title: s.title, stage: s.stage, updatedAt: s.updatedAt,
  branch: s.branch, pr: s.pr, specTask: s.specTask, worktree: worktreeInfo(s),
});

function listItems(ctx) {
  if (!existsSync(ctx.items)) return [];
  return readdirSync(ctx.items)
    .filter((d) => existsSync(join(ctx.items, d, 'state.json')))
    .map((d) => JSON.parse(readFileSync(join(ctx.items, d, 'state.json'), 'utf8')));
}

// ---------- commands ----------

const commands = {
  status(ctx, args) {
    const items = listItems(ctx).filter((s) => args.all || s.stage !== 'closed')
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    print({ repo: ctx.name, home: ctx.root, items: items.map(brief) });
  },

  show(ctx, args) {
    const id = needId(args._[1]);
    const s = load(ctx, id);
    const p = paths(ctx, id);
    const entries = existsSync(p.journal) ? parseJournal(readFileSync(p.journal, 'utf8')) : [];
    const files = Object.fromEntries(Object.entries(p).map(([k, v]) => [k, { path: v, exists: existsSync(v) }]));
    print({ ...brief(s), next: STAGE_INFO[s.stage], approvals: s.approvals, moves: s.moves, tasks: s.tasks, files,
      journalTail: entries.slice(-5) });
  },

  start(ctx, args) {
    const id = needId(args._[1]);
    const p = paths(ctx, id);
    const [item] = JSON.parse(ado(['show', String(id)]));
    if (!item) throw new Error(`work item ${id} not found`);
    let state;
    if (existsSync(p.state)) {
      state = { ...load(ctx, id), title: item.title, type: item.type, url: item.url, updatedAt: now() };
    } else {
      state = newState({ id, type: item.type, title: item.title, url: item.url, now: now() });
      mkdirSync(p.screenshots, { recursive: true });
    }
    save(ctx, state);
    ado(['show', String(id), '--md', '--out', p.context]);
    if (!existsSync(p.journal)) {
      writeFileSync(p.journal, `# Storyline: ${item.type} ${id}: ${item.title}\n`);
      journal(ctx, state, 'note', `Started work on ${item.type} ${id} (${item.state}): ${item.title}.`);
    }
    print({ ...brief(state), context: p.context, dir: p.dir, next: STAGE_INFO[state.stage] });
  },

  approve(ctx, args) {
    const id = needId(args._[1]);
    const before = load(ctx, id);
    const after = approve(before, { note: args.note, now: now() });
    save(ctx, after);
    journal(ctx, before, 'approval', `Developer approved **${before.stage}**${args.note ? `: ${args.note}` : '.'} Next: ${after.stage}.`);
    print({ id, approved: before.stage, stage: after.stage, next: STAGE_INFO[after.stage] });
  },

  move(ctx, args) {
    const id = needId(args._[1]);
    const to = checkStage(args._[2]);
    if (!args.reason) throw new Error('move needs --reason');
    const before = load(ctx, id);
    const after = move(before, { to, reason: args.reason, now: now() });
    save(ctx, after);
    journal(ctx, after, 'move', `Moved from ${before.stage} to ${to}: ${args.reason}`);
    print({ id, from: before.stage, stage: to, next: STAGE_INFO[to] });
  },

  log(ctx, args) {
    const id = needId(args._[1]);
    const s = load(ctx, id);
    const text = args.file !== undefined ? (args.file === '-' ? readFileSync(0, 'utf8') : readFileSync(resolve(args.file), 'utf8')) : args.text;
    const kind = args.kind ?? 'note';
    if (!['decision', 'change', 'test', 'review', 'note'].includes(kind)) throw new Error('--kind must be decision, change, test, review or note');
    journal(ctx, s, kind, text);
    save(ctx, { ...s, updatedAt: now() });
    print({ id, logged: kind, stage: s.stage });
  },

  set(ctx, args) {
    const id = needId(args._[1]);
    const s = load(ctx, id);
    const next = { ...s, updatedAt: now() };
    const n = (v, what) => { const x = Number(v); if (!Number.isInteger(x) || x <= 0) throw new Error(`--${what} expects an id`); return x; };
    if (args['spec-task'] !== undefined) next.specTask = n(args['spec-task'], 'spec-task');
    if (args.task) next.tasks = [...new Set([...s.tasks, ...args.task.map((t) => n(t, 'task'))])];
    if (args.pr !== undefined) next.pr = n(args.pr, 'pr');
    if (args.branch !== undefined) next.branch = args.branch;
    save(ctx, next);
    print(brief(next));
  },

  worktree(ctx, args) {
    const id = needId(args._[1]);
    const s = load(ctx, id);
    if (s.worktree && existsSync(s.worktree)) return print({ id, worktree: s.worktree, branch: s.branch, created: false });
    const slug = slugify(args.slug ?? s.title) || 'work';
    const branch = s.branch ?? `${ctx.config.branchPrefix}${id}-${slug}`;
    const dir = join(ctx.repo, ctx.config.worktreeDir, `${id}-${slug}`);
    const base = ctx.config.baseBranch;
    git(['fetch', 'origin', base], ctx.repo);
    const exists = git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], ctx.repo, { allowFail: true });
    git(['worktree', 'add', '--relative-paths', ...(exists ? [dir, branch] : ['-b', branch, dir, `origin/${base}`])], ctx.repo);
    for (const rel of ctx.config.copyIntoWorktree) {
      const from = join(ctx.repo, rel);
      if (existsSync(from)) cpSync(from, join(dir, rel), { recursive: true });
    }
    const next = { ...s, branch, worktree: dir, updatedAt: now() };
    save(ctx, next);
    journal(ctx, next, 'note', `Worktree \`${relative(ctx.repo, dir).replace(/\\/g, '/')}\` on branch \`${branch}\` from origin/${base}.`);
    print({ id, worktree: dir, branch, created: true });
  },

  verify(ctx, args) {
    const id = needId(args._[1]);
    const s = load(ctx, id);
    const v = ctx.config.verify;
    if (!v?.argv?.length) throw new Error('no "verify.argv" in .claude/engineeringflow.json; use the repo\'s own verify instructions');
    const worktree = s.worktree && existsSync(s.worktree) ? s.worktree : ctx.repo;
    const values = { worktree, worktreeRel: relative(ctx.repo, worktree).replace(/\\/g, '/') || '.', repo: ctx.repo };
    const [cmd, ...rest] = v.argv.map((a) => fillTemplate(a, values));
    const r = spawnSync(cmd, rest, { cwd: v.cwd ? fillTemplate(v.cwd, values) : worktree, stdio: 'inherit' });
    if (r.status !== 0) throw new Error(`verify failed (exit ${r.status})`);
    console.error('verify: OK');
  },

  storyline(ctx, args) {
    const id = needId(args._[1]);
    const s = load(ctx, id);
    const p = paths(ctx, id);
    const read = (f) => (existsSync(f) ? readFileSync(f, 'utf8') : null);
    const shots = existsSync(p.screenshots) ? readdirSync(p.screenshots).map((f) => join(p.screenshots, f)) : [];
    const commits = s.branch
      ? git(['log', '--reverse', '--format=%h %s', `origin/${ctx.config.baseBranch}..${s.branch}`], ctx.repo, { allowFail: true })
      : null;
    print({
      item: brief(s), context: read(p.context), spec: read(p.spec), journal: parseJournal(read(p.journal) ?? ''),
      verify: read(p.verify), commits: commits ? commits.split('\n') : [], screenshots: shots, prDraft: p.pr,
    });
  },

  sync(ctx, args) {
    const ids = args._[1] ? [needId(args._[1])] : listItems(ctx).filter((s) => !['closed'].includes(s.stage)).map((s) => s.id);
    const out = [];
    for (const id of ids) {
      const s = load(ctx, id);
      const [item] = JSON.parse(ado(['show', String(id)]));
      const result = { id, workItemState: item?.state ?? null, stage: s.stage };
      if (s.pr) {
        const pr = JSON.parse(ado(['pr', 'show', String(s.pr)]));
        result.pr = { id: s.pr, status: pr.status, votes: pr.reviewers.map((r) => `${r.name}: ${r.verdict}`) };
        if (pr.status === 'completed' && s.stage !== 'merged' && s.stage !== 'closed') {
          const next = move(s, { to: 'merged', reason: `PR ${s.pr} completed`, now: now() });
          save(ctx, next);
          journal(ctx, next, 'note', `PR ${s.pr} was merged.`);
          result.stage = 'merged';
        }
      }
      out.push(result);
    }
    print(out);
  },

  close(ctx, args) {
    const id = needId(args._[1]);
    const s = load(ctx, id);
    if (s.stage !== 'merged' && !args.force) throw new Error(`${id} is at "${s.stage}", not merged; pass --force to close it anyway`);
    const wt = worktreeInfo(s);
    if (wt?.dirty) throw new Error(`worktree ${wt.path} has uncommitted changes; commit, stash or discard them first`);
    const target = join(ctx.archive, `${id}-${now().slice(0, 10)}`);
    const plan = {
      id,
      removeWorktree: wt?.exists ? wt.path : null,
      deleteBranch: s.branch && git(['rev-parse', '--verify', '--quiet', `refs/heads/${s.branch}`], ctx.repo, { allowFail: true }) ? s.branch : null,
      archiveTo: target,
    };
    if (!args.yes) return print({ dryRun: true, ...plan });
    // --force only removes what the dirty check allowed: the copied, untracked files.
    if (plan.removeWorktree) git(['worktree', 'remove', '--force', plan.removeWorktree], ctx.repo);
    // -d refuses an unmerged branch unless the item was force-closed.
    if (plan.deleteBranch) git(['branch', args.force ? '-D' : '-d', plan.deleteBranch], ctx.repo, { allowFail: !args.force });
    const closed = move(s, { to: 'closed', reason: args.force ? 'closed without merge' : 'merged', now: now() });
    save(ctx, closed);
    journal(ctx, closed, 'note', 'Closed locally and archived.');
    mkdirSync(ctx.archive, { recursive: true });
    renameSync(itemDir(ctx, id), target);
    print({ closed: true, ...plan });
  },

  clean(ctx, args) {
    const olderThanMs = parseDuration(args['older-than'] ?? '30d');
    const items = listItems(ctx);
    const archives = existsSync(ctx.archive)
      ? readdirSync(ctx.archive).map((name) => ({ name, archivedAt: statSync(join(ctx.archive, name)).mtime.toISOString() }))
      : [];
    const plan = planClean({ items, archives, now: now(), olderThanMs });
    if (!args.yes) return print({ dryRun: true, ...plan, note: 'stale items are only listed; close them with "close <id> --force"' });
    const done = { closed: [], purged: [], failed: [] };
    for (const id of plan.close) {
      try { commands.close(ctx, { _: ['close', String(id)], yes: true }); done.closed.push(id); } catch (err) { done.failed.push({ id, error: err.message }); }
    }
    for (const name of plan.purge) { rmSync(join(ctx.archive, name), { recursive: true, force: true }); done.purged.push(name); }
    git(['worktree', 'prune'], ctx.repo, { allowFail: true });
    print({ ...done, stale: plan.stale });
  },
};

// ---------- main ----------

function main() {
  let args;
  try { args = parseArgs(process.argv.slice(2)); } catch (err) { console.error(`flow: ${err.message}`); process.exit(1); }
  const cmd = args._[0];
  if (args.help || !cmd) { console.log(HELP); process.exit(args.help ? 0 : 1); }
  if (!commands[cmd]) { console.error(`flow: unknown command "${cmd}"; see --help`); process.exit(1); }
  try {
    const ctx = repoContext();
    COPIED = ctx.config.copyIntoWorktree;
    commands[cmd](ctx, args);
  } catch (err) {
    console.error(`flow: ${err.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
