#!/usr/bin/env node
// ado: a general Azure DevOps CLI (Boards and pull requests) for agents and people. Node 18+, standard library only.
// Talks to the Azure DevOps REST API with a PAT (or an Azure CLI token).

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DONE_STATES, FIELD_ALIASES, LINKS, fieldOp, fieldName, frontier, htmlToText, mdToHtml, mergeTags, parseArgs, parseFieldArg, splitTags,
  parseRemote, relId, relationOp, summarize,
} from './lib.mjs';
import { PR_HELP, prCommands } from './pr.mjs';

const HELP = `Usage: node <plugin>/tools/ado/ado.mjs <command> [args] [options]

Read
  check                       Check auth and access to the organization and project.
  me                          The signed-in user (name, email, id).
  show <id> [<id>...]         Work items with their links. --md: a readable page instead of JSON
                              (adds parents and comments). --out <file> writes it to a file.
  comments <id>               Comments, oldest first.
  children <id> [--skip-tag t] Child items of <id>, with state and blockers (--skip-tag leaves out tagged ones, repeatable).
  frontier <id> [--skip-tag t] Children of <id> that can start now: not done, unassigned, all
                              blocked-by items done. Ready ones first, lowest id first.
  mine [--top N]              Open items assigned to you.
  query --wiql "<WIQL>"       Run a WIQL query (or --wiql-file <path>); returns the items.
                              @project, @Me and @today work as in the web UI.

Write
  create --type <type> --title <title> [fields] [links]
  update <id> [fields] [links] [--state S] [--assign me|<email>|none]
  comment <id> (--text <md> | --file <path|->)
  link <id> [links]           Add links.  unlink <id> [links]: remove them.

Pull requests: ado.mjs pr <subcommand>   (see: ado.mjs pr --help)

  fields:  --description <md> | --description-file <path|->   (also --acceptance[-file])
           --area <path> --iteration <path> --tags "a; b" --add-tag t --remove-tag t
           --field Name=value (repeatable; Name is a reference name or an alias below)
  links:   --parent <id> --child <id> --blocked-by <id> --blocks <id> --related <id>
           (all but --parent repeat). --blocked-by <x> on <id> means <x> must finish first.

Options
  --format md|html            Input format of description/acceptance/comment text (default md).
  --org <url> --project <name> --repo <name>  Override the target (default: parsed
                              from the git remote, or ADO_ORG / ADO_PROJECT / ADO_REPO).
  --dry-run                   Print the JSON patch instead of sending it (create/update/link).
  --help

Field aliases: ${Object.keys(FIELD_ALIASES).join(', ')}
Done states (for frontier): ${DONE_STATES.join(', ')}

Auth: AZURE_DEVOPS_EXT_PAT or AZURE_DEVOPS_PAT (scope: Work Items read & write); otherwise a
token from a signed-in Azure CLI (az login).
Output: JSON on stdout; errors on stderr with exit 1.`;

const API = '7.1';
const ADO_RESOURCE = '499b84ac-1321-427f-aa17-267ca6975798'; // Azure DevOps app id, for az tokens

// ---------- target and auth ----------

function target(args) {
  let org = args.org || process.env.ADO_ORG;
  let project = args.project || process.env.ADO_PROJECT;
  let repository = args.repo || process.env.ADO_REPO;
  if (!org || !project || !repository) {
    let remote = null;
    try {
      remote = execFileSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch { /* not a repo */ }
    const r = remote && parseRemote(remote);
    org ||= r?.organization;
    project ||= r?.project;
    repository ||= r?.repository;
  }
  if (!org || !project) throw new Error('no organization/project: run inside an Azure DevOps clone or pass --org and --project');
  return { org: org.replace(/\/$/, ''), project, repository };
}

let authHeader;
function auth() {
  if (authHeader) return authHeader;
  const pat = process.env.AZURE_DEVOPS_EXT_PAT || process.env.AZURE_DEVOPS_PAT;
  if (pat) return (authHeader = `Basic ${Buffer.from(`:${pat}`).toString('base64')}`);
  try {
    const token = execFileSync('az', ['account', 'get-access-token', '--resource', ADO_RESOURCE, '--query', 'accessToken', '-o', 'tsv'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], shell: process.platform === 'win32' }).trim();
    if (token) return (authHeader = `Bearer ${token}`);
  } catch { /* az missing or signed out */ }
  throw new Error('no credentials: set AZURE_DEVOPS_PAT (Work Items read & write) or run "az login"');
}

async function api(t, path, { method = 'GET', body, raw, contentType, base: baseUrl, project = false, patch = false, version = API } = {}) {
  const base = baseUrl ?? t.org + (project ? `/${encodeURIComponent(t.project)}` : '');
  const url = `${base}${path}${path.includes('?') ? '&' : '?'}api-version=${version}`;
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: {
        Authorization: auth(),
        'Content-Type': contentType ?? (patch ? 'application/json-patch+json' : 'application/json'),
        Accept: 'application/json',
      },
      body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
    });
  } catch (err) {
    throw new Error(`cannot reach ${t.org}: ${err.cause?.code || err.message}`);
  }
  const text = await res.text();
  // A rejected PAT often answers 203 with an HTML sign-in page instead of 401.
  if (res.status === 401 || res.status === 203 || /^\s*</.test(text)) {
    throw new Error(`Azure DevOps rejected the credentials (HTTP ${res.status}); check the PAT has not expired and has Work Items scope`);
  }
  let json;
  try { json = text ? JSON.parse(text) : {}; } catch { throw new Error(`non-JSON answer from ${path} (HTTP ${res.status})`); }
  if (!res.ok) throw new Error(`HTTP ${res.status} ${method} ${path}: ${json.message || text.slice(0, 300)}`);
  return json;
}

const print = (value) => console.log(JSON.stringify(value, null, 2));

function needId(value, what = 'work item id') {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new Error(`expected a ${what}, got "${value ?? ''}"`);
  return id;
}

async function getItems(t, ids, { relations = true, fields } = {}) {
  const out = [];
  for (let i = 0; i < ids.length; i += 200) {
    const batch = ids.slice(i, i + 200).join(',');
    const q = fields ? `&fields=${fields.map(fieldName).join(',')}` : relations ? '&$expand=relations' : '';
    out.push(...(await api(t, `/_apis/wit/workitems?ids=${batch}${q}&errorPolicy=omit`)).value.filter(Boolean));
  }
  const byId = new Map(out.map((w) => [w.id, w]));
  return ids.map((id) => byId.get(id)).filter(Boolean);
}

async function getComments(t, id) {
  const r = await api(t, `/_apis/wit/workItems/${id}/comments?$top=200`, { project: true, version: '7.1-preview.4' });
  return (r.comments ?? []).slice().reverse().map((c) => ({
    id: c.id, by: c.createdBy?.displayName, date: c.createdDate, text: htmlToText(c.text),
  }));
}

// ---------- input ----------

function readText(args, name) {
  const file = args[`${name}-file`];
  let text = args[name];
  if (file !== undefined) text = file === '-' ? readFileSync(0, 'utf8') : readFileSync(resolve(file), 'utf8');
  if (text === undefined) return undefined;
  const format = args.format ?? 'md';
  if (!['md', 'html'].includes(format)) throw new Error('--format must be md or html');
  return format === 'md' ? mdToHtml(text) : text;
}

// Text from --<name> or --<name>-file, unconverted (pull requests take Markdown as-is).
function readRaw(args, name) {
  const file = args[`${name}-file`];
  if (file !== undefined) return file === '-' ? readFileSync(0, 'utf8') : readFileSync(resolve(file), 'utf8');
  return args[name];
}

async function resolveAssignee(t, value) {
  if (value === 'none') return '';
  if (value !== 'me') return value;
  const me = await whoami(t);
  return me.email || me.name;
}

async function whoami(t) {
  const c = await api(t, '/_apis/connectionData', { version: '7.1-preview.1' });
  const u = c.authenticatedUser ?? {};
  return { name: u.providerDisplayName, email: u.properties?.Account?.$value ?? null, id: u.id };
}

// Field and link operations shared by create and update.
async function buildOps(t, args, current) {
  const ops = [];
  if (args.title !== undefined) ops.push(fieldOp('title', args.title));
  const description = readText(args, 'description');
  if (description !== undefined) ops.push(fieldOp('description', description));
  const acceptance = readText(args, 'acceptance');
  if (acceptance !== undefined) ops.push(fieldOp('acceptance', acceptance));
  if (args.area !== undefined) ops.push(fieldOp('area', args.area));
  if (args.iteration !== undefined) ops.push(fieldOp('iteration', args.iteration));
  if (args.state !== undefined) ops.push(fieldOp('state', args.state));
  if (args.reason !== undefined) ops.push(fieldOp('reason', args.reason));
  if (args.assign !== undefined) ops.push(fieldOp('assigned', await resolveAssignee(t, args.assign)));
  if (args.tags !== undefined || args['add-tag'] || args['remove-tag']) {
    const base = args.tags !== undefined ? args.tags : current?.fields?.['System.Tags'];
    ops.push(fieldOp('tags', mergeTags(base, args['add-tag'], args['remove-tag'])));
  }
  for (const f of args.field ?? []) ops.push(fieldOp(...parseFieldArg(f)));
  ops.push(...linkOps(t, args));
  return ops;
}

function linkOps(t, args) {
  const ops = [];
  if (args.parent !== undefined) ops.push(relationOp(t.org, 'parent', args.parent));
  for (const name of ['child', 'blocked-by', 'blocks', 'related']) {
    for (const id of args[name] ?? []) ops.push(relationOp(t.org, name, id));
  }
  return ops;
}

async function send(t, path, ops, args, opts = {}) {
  if (args['dry-run']) return print({ dryRun: true, path, ops });
  if (!ops.length) throw new Error('nothing to change: pass fields or links');
  const item = await api(t, path, { method: opts.method ?? 'PATCH', body: ops, patch: true, project: opts.project });
  print(summarize(item, t.org, t.project));
}

// ---------- commands ----------

const commands = {
  async check(t) {
    const me = await whoami(t);
    const p = await api(t, `/_apis/projects/${encodeURIComponent(t.project)}`);
    print({ ok: true, org: t.org, project: p.name, user: me.email || me.name });
  },

  async me(t) { print(await whoami(t)); },

  async show(t, args) {
    const ids = args._.slice(1).map((v) => needId(v));
    if (!ids.length) throw new Error('usage: show <id> [<id>...]');
    const items = await getItems(t, ids);
    if (!args.md) {
      return print(items.map((w) => ({
        ...summarize(w, t.org, t.project),
        description: htmlToText(w.fields['System.Description']),
        acceptance: htmlToText(w.fields['Microsoft.VSTS.Common.AcceptanceCriteria']),
        repro: htmlToText(w.fields['Microsoft.VSTS.TCM.ReproSteps']) || undefined,
      })));
    }
    const pages = [];
    for (const w of items) pages.push(await page(t, w));
    const md = pages.join('\n\n---\n\n');
    if (!args.out) return void console.log(md);
    mkdirSync(dirname(resolve(args.out)), { recursive: true });
    writeFileSync(resolve(args.out), md);
    print({ written: resolve(args.out) });
  },

  async comments(t, args) { print(await getComments(t, needId(args._[1]))); },

  async children(t, args) {
    const [parent] = await getItems(t, [needId(args._[1])]);
    if (!parent) throw new Error(`work item ${args._[1]} not found`);
    print(await childReport(t, parent, args['skip-tag']));
  },

  async frontier(t, args) {
    const [parent] = await getItems(t, [needId(args._[1])]);
    if (!parent) throw new Error(`work item ${args._[1]} not found`);
    const all = await childReport(t, parent, args['skip-tag']);
    print(all.filter((c) => c.state !== undefined && !DONE_STATES.includes(c.state))
      .sort((a, b) => Number(b.ready) - Number(a.ready) || a.id - b.id));
  },

  async mine(t, args) {
    const top = Math.max(1, Math.min(200, Number(args.top) || 50));
    const wiql = `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project
      AND [System.AssignedTo] = @Me AND [System.State] NOT IN (${DONE_STATES.map((s) => `'${s}'`).join(', ')})
      ORDER BY [Microsoft.VSTS.Common.Priority] ASC, [System.ChangedDate] DESC`;
    print((await runQuery(t, wiql, top)).map((w) => summarize(w, t.org, t.project)));
  },

  async query(t, args) {
    const wiql = args['wiql-file'] ? readFileSync(resolve(args['wiql-file']), 'utf8') : args.wiql;
    if (!wiql) throw new Error('usage: query --wiql "<WIQL>" | --wiql-file <path>');
    const top = Math.max(1, Math.min(1000, Number(args.top) || 200));
    print((await runQuery(t, wiql, top)).map((w) => summarize(w, t.org, t.project)));
  },

  async create(t, args) {
    if (!args.type || !args.title) throw new Error('create needs --type and --title');
    const ops = await buildOps(t, args);
    await send(t, `/_apis/wit/workitems/$${encodeURIComponent(args.type)}`, ops, args, { method: 'POST', project: true });
  },

  async update(t, args) {
    const id = needId(args._[1]);
    const needsCurrent = args['add-tag'] || args['remove-tag'];
    const current = needsCurrent ? (await getItems(t, [id], { relations: false }))[0] : undefined;
    await send(t, `/_apis/wit/workitems/${id}`, await buildOps(t, args, current), args);
  },

  async link(t, args) {
    await send(t, `/_apis/wit/workitems/${needId(args._[1])}`, linkOps(t, args), args);
  },

  async unlink(t, args) {
    const id = needId(args._[1]);
    const [item] = await getItems(t, [id]);
    if (!item) throw new Error(`work item ${id} not found`);
    const wanted = linkOps(t, args).map((o) => `${o.value.rel}|${relId(o.value)}`);
    if (!wanted.length) throw new Error('usage: unlink <id> --parent X | --child X | --blocked-by X | --blocks X | --related X');
    const indexes = (item.relations ?? []).map((r, i) => (wanted.includes(`${r.rel}|${relId(r)}`) ? i : -1)).filter((i) => i >= 0);
    if (indexes.length !== wanted.length) throw new Error('some of those links do not exist on this item');
    // Remove from the highest index down so earlier indexes stay valid.
    const ops = [{ op: 'test', path: '/rev', value: item.rev },
      ...indexes.sort((a, b) => b - a).map((i) => ({ op: 'remove', path: `/relations/${i}` }))];
    await send(t, `/_apis/wit/workitems/${id}`, ops, args);
  },

  async pr(t, args) {
    const sub = prCommands[args._[1]];
    if (!sub) throw new Error(`unknown pr command "${args._[1]}"; see "pr --help"`);
    await sub(t, args, { api, print, whoami, readRaw });
  },

  async comment(t, args) {
    const id = needId(args._[1]);
    const text = readText({ ...args, description: args.text, 'description-file': args.file }, 'description');
    if (!text) throw new Error('usage: comment <id> --text <md> | --file <path|->');
    if (args['dry-run']) return print({ dryRun: true, id, text });
    const c = await api(t, `/_apis/wit/workItems/${id}/comments`, { method: 'POST', body: { text }, project: true, version: '7.1-preview.4' });
    print({ id, commentId: c.id });
  },
};

async function runQuery(t, wiql, top) {
  const r = await api(t, `/_apis/wit/wiql?$top=${top}`, { method: 'POST', body: { query: wiql }, project: true });
  const ids = r.workItems?.map((w) => w.id)
    ?? [...new Set((r.workItemRelations ?? []).map((x) => x.target?.id).filter(Boolean))];
  return ids.length ? getItems(t, ids, { relations: false }) : [];
}

async function childReport(t, parent, skipTags = []) {
  const childIds = (parent.relations ?? []).filter((r) => r.rel === LINKS.child).map(relId);
  if (!childIds.length) return [];
  const skip = new Set(skipTags.map((s) => s.toLowerCase()));
  const children = (await getItems(t, childIds))
    .filter((c) => !splitTags(c.fields['System.Tags']).some((tag) => skip.has(tag.toLowerCase())));
  const blockerIds = [...new Set(children.flatMap((c) => (c.relations ?? [])
    .filter((r) => r.rel === LINKS['blocked-by']).map(relId)))];
  const blockers = blockerIds.length ? await getItems(t, blockerIds, { fields: ['System.Id', 'System.State'] }) : [];
  const stateOf = new Map(blockers.map((b) => [b.id, b.fields['System.State']]));
  const done = children.filter((c) => DONE_STATES.includes(c.fields['System.State']))
    .map((c) => ({ id: c.id, title: c.fields['System.Title'], state: c.fields['System.State'], ready: false }));
  return [...frontier(children, stateOf), ...done].sort((a, b) => a.id - b.id);
}

async function page(t, w) {
  const f = w.fields;
  const parents = [];
  let pid = f['System.Parent'];
  while (pid && parents.length < 3) {
    const [p] = await getItems(t, [pid], { relations: false });
    if (!p) break;
    parents.push(p);
    pid = p.fields['System.Parent'];
  }
  const s = summarize(w, t.org, t.project);
  const comments = await getComments(t, w.id).catch(() => []);
  const section = (title, body) => (body ? `## ${title}\n\n${body}\n` : null);
  const links = Object.entries(s.links ?? {}).map(([k, ids]) => `- ${k}: ${ids.join(', ')}`).join('\n');
  return [
    `# ${s.type} ${s.id}: ${s.title}`,
    '',
    `State: ${s.state} · Assigned: ${s.assigned ?? '-'} · Iteration: ${s.iteration ?? '-'}${s.tags.length ? ` · Tags: ${s.tags.join(', ')}` : ''}`,
    `Link: ${s.url}`,
    `Fetched: ${new Date().toISOString()} (a working copy; Azure Boards is the record)`,
    '',
    section('Description', htmlToText(f['System.Description'])),
    section('Repro steps', htmlToText(f['Microsoft.VSTS.TCM.ReproSteps'])),
    section('Acceptance criteria', htmlToText(f['Microsoft.VSTS.Common.AcceptanceCriteria'])),
    section('Links', links),
    section('Parents (product intent)', parents.map((p) =>
      `### ${p.fields['System.WorkItemType']} ${p.id}: ${p.fields['System.Title']}\n\n${htmlToText(p.fields['System.Description']) || '(no description)'}\n`).join('\n')),
    section('Comments (oldest first)', comments.map((c) => `**${c.by ?? '?'}**, ${String(c.date).slice(0, 10)}:\n${c.text}`).join('\n\n')),
  ].filter((x) => x !== null).join('\n');
}

// ---------- main ----------

async function main() {
  let args;
  try { args = parseArgs(process.argv.slice(2)); } catch (err) { console.error(`ado: ${err.message}`); process.exit(1); }
  const cmd = args._[0];
  if (cmd === 'pr' && (args.help || !args._[1])) { console.log(PR_HELP); process.exit(args.help ? 0 : 1); }
  if (args.help || !cmd) { console.log(HELP); process.exit(args.help ? 0 : 1); }
  if (!commands[cmd]) { console.error(`ado: unknown command "${cmd}"; see --help`); process.exit(1); }
  try {
    await commands[cmd](target(args), args);
  } catch (err) {
    console.error(`ado: ${err.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
export { commands };
