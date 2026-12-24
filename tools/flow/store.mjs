// The workspace: the plugin's own folder in the developer's user folder, with one record per work item. No network.
//   ~/.engineeringflow/workspace/<repo>/config.json           whether and how this repo is connected to a board
//   ~/.engineeringflow/workspace/<repo>/items/<id>/item.json  stage, points, tickets, findings, results, changes, log
//   ~/.engineeringflow/workspace/<repo>/items/<id>/*.md       story, agreement, pr, T1, T2, ...

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { ENDED, hash, pending } from './model.mjs';

export const DOCS = ['story', 'agreement', 'pr'];
export const root = () => resolve(process.env.ENGINEERINGFLOW_WORKSPACE || join(homedir(), '.engineeringflow', 'workspace'));

export function git(cwd, ...args) {
  try { return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; }
}

// One repo has one folder, also from a subfolder, a worktree or a second clone of the same remote.
export function openRepo(cwd = process.cwd()) {
  const remote = git(cwd, 'remote', 'get-url', 'origin');
  const [common, own] = git(cwd, 'rev-parse', '--git-common-dir', '--absolute-git-dir').split('\n');
  const home = common ? dirname(resolve(cwd, common)) : resolve(cwd);
  const clean = remote.replace(/^(\w+:\/\/)[^/@]*@/, '$1').replace(/\.git\/?$/, '').replace(/\/$/, '');
  const name = basename(clean.replaceAll('\\', '/') || home).replace(/[^\w.-]+/g, '-') || 'repo';
  let real = home;
  try { real = realpathSync.native(home); } catch { /* keep */ }
  return { cwd, name, remote, dir: join(root(), `${name}-${hash((clean || real).toLowerCase()).slice(0, 6)}`), branch: (own && load(join(own, 'HEAD'))?.match(/^ref: refs\/heads\/(.+)/)?.[1].trim()) || '' };
}

const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function save(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, text);
  for (let left = 20; ; left--) {
    try { return renameSync(`${file}.tmp`, file); } catch (err) {
      // On Windows a virus scanner or an editor can hold the file for a moment.
      if (!left || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) throw err;
      wait(50);
    }
  }
}
const load = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : null);

// One command at a time changes the records of a repo, so that parallel calls don't lose each other's work.
export function lock(repo) {
  const file = join(repo.dir, 'lock');
  const gone = () => {
    try {
      if (Date.now() - statSync(file).mtimeMs > 600_000) return true;
      const pid = Number(readFileSync(file, 'utf8'));
      if (!pid) return false; // being written right now
      try { process.kill(pid, 0); return false; } catch (err) { return err.code === 'ESRCH'; }
    } catch { return false; }
  };
  mkdirSync(repo.dir, { recursive: true });
  for (let left = 300; ; left--) {
    try { writeFileSync(file, String(process.pid), { flag: 'wx' }); break; } catch (err) {
      if (!['EEXIST', 'EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err;
      if (!left) throw new Error('another flow command for this repo is still running; try again when it is finished');
      if (gone()) try { unlinkSync(file); } catch { /* somebody else was faster */ }
      wait(100);
    }
  }
  const release = () => { process.off('exit', release); try { unlinkSync(file); } catch { /* gone already */ } };
  process.on('exit', release);
  return release;
}

export const readConfig = (repo) => JSON.parse(load(join(repo.dir, 'config.json')) ?? '{"mode":"local"}');
export const saveConfig = (repo, config) => save(join(repo.dir, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);

// ---------- items ----------

export function checkId(id) {
  if (!/^\w[\w.-]{0,60}$/.test(String(id)) || String(id).endsWith('.')) throw new Error(`"${id}" is not a work item id`);
  return String(id);
}
const folder = (repo, id) => join(repo.dir, 'items', checkId(id));
export const hasItem = (repo, id) => existsSync(join(folder(repo, id), 'item.json'));

export function readItem(repo, id) {
  const text = load(join(folder(repo, id), 'item.json'));
  if (!text) throw new Error(`there is no record of work item ${id} yet; begin with: start ${id}`);
  return JSON.parse(text);
}

export function saveItem(repo, item, what) {
  item.updated = new Date().toISOString();
  if (what) item.log.push({ at: item.updated, what });
  save(join(folder(repo, item.id), 'item.json'), `${JSON.stringify(item, null, 2)}\n`);
  return item;
}

export function listItems(repo) {
  const dir = join(repo.dir, 'items');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((id) => existsSync(join(dir, id, 'item.json'))).map((id) => readItem(repo, id))
    .sort((a, b) => b.updated.localeCompare(a.updated));
}

export const nextLocalId = (repo) => String(Math.max(0, ...listItems(repo).map((i) => Number(i.id)).filter(Number.isInteger)) + 1);

export const baseOf = (repo, config) => config.base ?? (git(repo.cwd, 'rev-parse', '--abbrev-ref', 'origin/HEAD').replace(/^origin\//, '') || 'main');

// Whether the branch that is checked out holds the work of this item. wi/<id>-... says so by its name. Any other branch
// belongs to the first item that used it.
export const named = (branch, id) => branch === `wi/${id}` || branch.startsWith(`wi/${id}-`);
export function ownBranch(repo, config, item) {
  if (!repo.branch) return false;
  if (named(repo.branch, item.id) || item.branch === repo.branch) return true;
  if (repo.branch.startsWith('wi/') || item.branch || repo.branch === baseOf(repo, config)) return false;
  return !listItems(repo).some((i) => i.id !== item.id && i.branch === repo.branch);
}

// The commits a push would send, or null when the remote has them all.
export function toPush(repo, config, branch = repo.branch) {
  if (!branch) return null;
  const head = branch === repo.branch ? 'HEAD' : `refs/heads/${branch}`;
  const count = (range) => { const n = git(repo.cwd, 'rev-list', '--count', range); return n === '' ? null : Number(n); };
  const commits = count(`origin/${branch}..${head}`);
  if (commits === 0) return null;
  return { branch, commits: commits ?? count(`origin/${baseOf(repo, config)}..${head}`) };
}

// The item that was named last on this branch. Without it, a second item that begins on the branch of the first would be mixed up with it.
const lastFile = (repo) => join(repo.dir, 'last.json');
const readLast = (repo) => { try { return JSON.parse(load(lastFile(repo)) ?? '{}'); } catch { return {}; } };
const lastNamed = (repo) => readLast(repo)[repo.branch];
export function remember(repo, id) {
  if (repo.branch && lastNamed(repo) !== String(id)) save(lastFile(repo), JSON.stringify({ ...readLast(repo), [repo.branch]: String(id) }));
  return id;
}

// The item a command is about: the one named, or that of the branch, or the only open one. It never guesses between two.
export function currentId(repo, given) {
  if (given !== undefined) return checkId(given);
  const items = listItems(repo);
  const show = (list) => list.map((i) => `${i.id} (${i.title}, ${i.stage})`).join(', ');
  const open = items.filter((i) => !ENDED.includes(i.stage));
  const onBranch = items.filter((i) => named(repo.branch, i.id) || (repo.branch && i.branch === repo.branch && !ENDED.includes(i.stage))).sort((a, b) => b.id.length - a.id.length);
  const found = onBranch.find((i) => !ENDED.includes(i.stage)) ?? onBranch[0];
  if (found) {
    const other = open.find((i) => i.id !== found.id && i.id === lastNamed(repo));
    if (other) throw new Error(`which work item? This branch belongs to ${show([found])}, but the last one named here was ${show([other])}. Name the number until that one has its own branch`);
    if (!ENDED.includes(found.stage) || !open.length) return found.id;
    throw new Error(`which work item? This branch belongs to ${show([found])}. Open: ${show(open)}. Name the number`);
  }
  if (repo.branch.startsWith('wi/')) throw new Error(`there is no record for the branch ${repo.branch}. Begin with: start <number>${items.length ? `, or name one: ${show(items.slice(0, 5))}` : ''}`);
  if (open.length === 1) return open[0].id;
  if (open.length) throw new Error(`which work item? Open: ${show(open)}. Name the number`);
  throw new Error(`there is no open work item; begin with: start${items.length ? `. For an earlier one, name its number: ${show(items.slice(0, 5))}` : ''}`);
}

// ---------- texts ----------

export function docName(item, name) {
  if (DOCS.includes(name) || item.tickets.some((t) => t.key === name && !t.self)) return name;
  throw new Error(`unknown text "${name}"; there are: ${[...DOCS, ...item.tickets.filter((t) => !t.self).map((t) => t.key)].join(', ')}`);
}
export const readDoc = (repo, id, name) => load(join(folder(repo, id), `${name}.md`))?.trimEnd() ?? null;
export const saveDoc = (repo, id, name, text) => save(join(folder(repo, id), `${name}.md`), `${String(text).trimEnd()}\n`);
export const readDocs = (repo, item) => Object.fromEntries([...DOCS, ...item.tickets.map((t) => t.key)].map((n) => [n, readDoc(repo, item.id, n)]));

// ---------- what the developer was asked ----------

// Everything that a publish or merge would send, as one short text. The guard notes it together with its question, and the
// command compares it before it sends: so nothing goes out that the question didn't show, however the command was written.
export function fingerprint(repo, item, ops, command, args) {
  const heads = git(repo.cwd, 'rev-parse', 'HEAD', ...(item.branch && item.branch !== repo.branch ? [`refs/heads/${item.branch}`] : []));
  return hash(JSON.stringify([command, item.id, args.strategy ?? '', Boolean(args.push), repo.branch, heads, item.pr?.id ?? '', item.board?.id ?? '',
    ops.map((o) => [o.op, o.key ?? '', o.label, o.text ?? '', o.ref?.thread ?? '']), ['ADO_ORG', 'ADO_PROJECT', 'ADO_REPO'].map((k) => process.env[k] ?? '')]));
}
const noteFile = (repo, item) => join(folder(repo, item.id), 'asked');
export const note = (repo, item, text) => save(noteFile(repo, item), text);
export function wasAsked(repo, item, text) {
  const asked = load(noteFile(repo, item));
  try { unlinkSync(noteFile(repo, item)); } catch { /* there is none */ }
  return asked === text;
}

// For the guard's question: what a publish would send right now.
export function describePending(cwd, id) {
  const repo = openRepo(cwd);
  const item = readItem(repo, currentId(repo, id));
  return { item, repo, ops: pending(item, readDocs(repo, item)) };
}
