// Azure DevOps for a work item: read the story, the spec, the tickets and the pull request, and send what waits.
// Only publish() and merge() write. The guard hook asks the developer before a command that reaches them.

import { execFileSync } from 'node:child_process';
import { api, getComments, getItems, page, target, whoami } from '../ado/ado.mjs';
import { LINKS, fieldOp, htmlToText, mdToHtml, mergeTags, relId, relationOp, splitTags, summarizePr, summarizeThread } from '../ado/lib.mjs';
import { MERGES, prCommands, prPath } from '../ado/pr.mjs';
import { applyAgreement, blockers, changeText, hash, isTicketText, parseAgreement, pending, prLimit, prText, prTitle, readCovers, renamed, ticketText, withoutCovers } from './model.mjs';
import { baseOf, git, named, ownBranch, readDoc, readDocs, saveDoc, saveItem, toPush } from './store.mjs';

export { MERGES };
const TAGS = { spec: 'spec', ticket: 'planned' };
const field = (w, name) => w.fields?.[name];
const description = (w) => field(w, 'System.Description');
const person = (p) => p?.uniqueName ?? p?.displayName ?? null;
const isMe = (me, who) => [me.email, me.name].filter(Boolean).some((x) => x.toLowerCase() === String(who).toLowerCase());
const seconds = (n) => new Promise((done) => { setTimeout(done, n * 1000); });
const silent = { print: () => {} };
const boardOf = (t, b) => (b?.project ? { ...t, project: b.project } : t); // the board may be in another project than the code

// ---------- states: what a board calls "doing" and "done" differs per type, and the board knows it ----------

const CATEGORY = { Proposed: 'todo', InProgress: 'doing', Resolved: 'done', Completed: 'done', Removed: 'removed' };

async function statesOf(t, config, type) {
  config.states ??= {};
  if (!config.states[type]) {
    const r = await api(t, `/_apis/wit/workitemtypes/${encodeURIComponent(type)}/states`, { project: true });
    config.states[type] = (r.value ?? []).map((s) => ({ name: s.name, category: s.category }));
  }
  return config.states[type];
}

async function toLocal(t, config, w) {
  const [type, name] = [field(w, 'System.WorkItemType'), field(w, 'System.State')];
  const named = Object.entries(config.names?.[type] ?? {}).find(([, v]) => v === name)?.[0];
  const known = async () => (await statesOf(t, config, type)).find((s) => s.name === name);
  if (!named && !await known()) delete config.states[type]; // the board got a new state meanwhile
  return named ?? CATEGORY[(await known())?.category] ?? 'todo';
}

async function toBoard(t, config, type, state) {
  const wanted = config.names?.[type]?.[state];
  if (wanted) return wanted;
  const states = await statesOf(t, config, type);
  const first = (category) => states.find((s) => s.category === category)?.name;
  const found = { todo: first('Proposed'), doing: first('InProgress'), done: first('Completed'), removed: first('Removed') ?? first('Completed') }[state];
  if (!found) throw new Error(`the board has no "${state}" state for ${type}; name it with: connect --state "${type}:${state}=<name>"`);
  return found;
}

// ---------- connect ----------

export async function connect(config, args) {
  const t = target({});
  const me = await whoami(t);
  await api(t, `/_apis/projects/${encodeURIComponent(t.project)}`);
  const next = { ...config, mode: 'azure', ticketType: args['ticket-type'] ?? config.ticketType ?? 'Task', names: config.names ?? {}, states: {} };
  if (args.base) next.base = args.base;
  for (const s of args.states ?? []) {
    const m = s.match(/^(.+):(todo|doing|done)=(.+)$/);
    if (!m) throw new Error('--state expects "<type>:<todo|doing|done>=<state on the board>"');
    (next.names[m[1]] ??= {})[m[2]] = m[3];
  }
  const shown = {};
  for (const s of ['todo', 'doing', 'done']) shown[s] = await toBoard(t, next, next.ticketType, s);
  return { config: next, project: t.project, user: me.email || me.name, states: shown };
}

// ---------- read ----------

// Takes over what others changed on Azure DevOps and returns it as lines for the developer. Unsent local edits are kept.
export async function refresh(repo, config, item, { take, because, wording } = {}) {
  const code = target({});
  const me = await whoami(code);
  const news = [];
  const [story] = await getItems(code, [Number(item.id)]);
  if (!story) throw new Error(`work item ${item.id} is not on the board, or you can't see it`);
  const b = (item.board ??= { id: story.id });
  const first = !b.type;
  const was = { is: b.is, other: b.other };
  b.project = field(story, 'System.TeamProject');
  const t = boardOf(code, b);
  Object.assign(b, { type: field(story, 'System.WorkItemType'), area: field(story, 'System.AreaPath'), iteration: field(story, 'System.IterationPath'), is: await toLocal(t, config, story), code: Boolean(t.repository) });
  if (first) Object.assign(b, { state: field(story, 'System.State'), began: b.is });
  if (!first && was.is !== b.is) news.push(`the work item is now "${field(story, 'System.State')}"`);
  if (b.is === 'done' && b.want === 'doing') delete b.want;
  const owner = person(field(story, 'System.AssignedTo'));
  b.mine = Boolean(owner) && isMe(me, owner);
  b.other = owner && !b.mine ? owner : undefined;
  if (!first && b.other && b.other !== was.other) news.push(`the work item is now assigned to ${b.other}`);
  if (b.other && b.other !== b.takeover && b.want === 'doing' && !b.claimed) {
    delete b.want; // else every publish would stop here
    news.push(`so it stays with ${b.other}, and only your own work is sent. If the developer wants to take it over: start ${item.id} --claim`);
  }
  item.title = field(story, 'System.Title');
  const read = hash([item.title, description(story), field(story, 'Microsoft.VSTS.TCM.ReproSteps'), field(story, 'Microsoft.VSTS.Common.AcceptanceCriteria')].join('\n'));
  if (!first && b.read !== read) { item.storyChanged = true; news.push('the text of the work item was changed; read story shows it'); }
  b.read = read;
  saveDoc(repo, item.id, 'story', await page(t, story));
  await newComments(t, 'the work item', b, first, news);

  const childIds = (story.relations ?? []).filter((r) => r.rel === LINKS.child).map(relId);
  const children = childIds.length ? await getItems(t, childIds) : [];
  const tagged = (w, tag) => splitTags(field(w, 'System.Tags')).some((x) => x.toLowerCase() === tag);
  const spec = children.find((w) => w.id === b.spec?.id) ?? (b.spec ? null : children.find((w) => tagged(w, TAGS.spec) && parses(htmlToText(description(w)))));
  if (spec) {
    const known = Boolean(b.spec);
    b.spec ??= { id: spec.id };
    b.spec.is = await toLocal(t, config, spec);
    takeAgreement(repo, item, spec, { take, because, wording }, news);
    await newComments(t, 'the spec', b.spec, !known, news);
  }

  const planned = children.filter((w) => item.tickets.some((x) => x.board?.id === w.id) || (tagged(w, TAGS.ticket) && w.id !== b.spec?.id && isTicketText(htmlToText(description(w))))).sort((x, y) => x.id - y.id);
  for (const w of planned) await takeTicket(t, repo, config, item, w, me, take, news);
  const byId = new Map(item.tickets.filter((x) => x.board?.id).map((x) => [x.board.id, x]));
  for (const w of planned) {
    const ticket = byId.get(w.id);
    const order = (w.relations ?? []).filter((r) => r.rel === LINKS['blocked-by']).map((r) => byId.get(relId(r))?.key).filter(Boolean);
    if (ticket.board.after === undefined || ticket.board.after.join() === ticket.after.join()) ticket.after = order; // else the change made here still waits
    ticket.board.after = order;
  }
  for (const x of byId.values()) {
    if (planned.some((w) => w.id === x.board.id) || x.state === 'removed') continue;
    x.state = 'removed';
    x.board.is = 'removed';
    news.push(`${x.key} is no longer under this work item`);
  }
  if (first && (spec || planned.length)) item.found = planned.length ? 'build' : 'plan';
  if (code.repository) await takePullRequest(code, repo, config, item, news);
  return news;
}

const parses = (text) => { try { return parseAgreement(text).found.size > 0; } catch { return false; } };

// The spec on the board is the agreement. If somebody changed a point there, the developer decides what it means.
function takeAgreement(repo, item, w, { take, because, wording }, news) {
  const link = item.board.spec;
  const html = hash(description(w));
  if (link.html === html) { delete link.conflict; return; }
  const local = readDoc(repo, item.id, 'agreement');
  if (take === 'mine' && local !== null) { Object.assign(link, { html, sent: null, conflict: undefined }); return; }
  const theirs = htmlToText(description(w));
  const accept = (options) => {
    const r = applyAgreement(item, theirs, { ...options, board: true });
    saveDoc(repo, item.id, 'agreement', r.text);
    Object.assign(link, { html, sent: hash(r.text), conflict: undefined });
    return r.news;
  };
  if (local === null) {
    accept({ trust: true });
    for (const p of Object.values(item.points)) p.agreed = true;
    item.agreed = true;
    news.push(`the spec was found on the board, with ${Object.keys(item.points).join(', ')}`);
    return;
  }
  const mine = parseAgreement(htmlToText(mdToHtml(local))).found;
  let now;
  try { now = parseAgreement(theirs).found; } catch (err) {
    link.conflict = true;
    news.push(`the spec was changed on the board and can't be read any more: ${err.message}. It has to be corrected there, or: refresh --take mine`);
    return;
  }
  const differ = [...new Set([...mine.keys(), ...now.keys()])].filter((id) => mine.get(id)?.text !== now.get(id)?.text || mine.get(id)?.flag !== now.get(id)?.flag);
  const edited = link.sent !== undefined && link.sent !== hash(local); // undefined: created by a publish that was interrupted
  if (!differ.length && !edited) { accept({ wording: [...now.keys()] }); news.push('the spec was edited on the board; its points are the same'); return; }
  if (take === 'board') { news.push(...accept({ because: because ?? 'changed on the board', wording: wording ?? [] })); return; }
  link.conflict = true;
  for (const id of differ) news.push(`${id} was changed on the board${edited ? ', and the spec here too' : ''}. Here: "${mine.get(id)?.text ?? '-'}" · On the board: "${now.get(id)?.text ?? '-'}"`);
  if (!differ.length) news.push('the spec was changed on the board and here');
  news.push('the developer decides: refresh --take board (add --wording <ids> if only the words are better), or --take mine');
}

async function takeTicket(t, repo, config, item, w, me, take, news) {
  let ticket = item.tickets.find((x) => x.board?.id === w.id);
  const known = Boolean(ticket);
  if (!ticket) { // created by a publish that was interrupted
    ticket = item.tickets.find((x) => !x.self && !x.board?.id && x.state !== 'removed' && x.title === field(w, 'System.Title'));
    if (ticket) ticket.board = { ...ticket.board, id: w.id, title: ticket.title, is: 'todo' };
  }
  if (!ticket) {
    ticket = { key: `T${Math.max(0, ...item.tickets.map((x) => Number(x.key.slice(1)))) + 1}`, covers: {}, after: [], state: 'todo', board: { id: w.id } };
    item.tickets.push(ticket);
    news.push(`${ticket.key} "${field(w, 'System.Title')}" was found on the board`);
  }
  const link = ticket.board;
  if (!known || link.title === ticket.title) ticket.title = field(w, 'System.Title');
  link.title = field(w, 'System.Title');

  const html = hash(description(w));
  if (link.html === html) delete link.conflict;
  else {
    const local = readDoc(repo, item.id, ticket.key);
    const edited = local !== null && link.sent !== undefined && link.sent !== hash(ticketText(ticket, local));
    if (known) news.push(`${ticket.key} was changed on the board${edited ? ', and here too. The developer decides: refresh --take board|mine' : ''}`);
    if (edited && !take) link.conflict = true;
    else {
      Object.assign(link, { html, conflict: undefined });
      if (edited && take === 'mine') link.sent = null;
      else {
        const body = htmlToText(description(w));
        const covers = Object.entries(readCovers(body)).filter(([id]) => item.points[id]);
        if (covers.length) ticket.covers = Object.fromEntries(covers);
        saveDoc(repo, item.id, ticket.key, withoutCovers(body));
        link.sent = hash(ticketText(ticket, withoutCovers(body)));
      }
    }
  }
  let is = await toLocal(t, config, w);
  if (is === 'done' && ticket.state === 'removed') is = 'removed'; // some boards have no other end than "Done"
  if (is !== link.is) {
    if (link.is && is !== ticket.state) news.push(`${ticket.key} is now "${field(w, 'System.State')}" on the board`);
    if (!link.is || ticket.state === link.is || is === 'removed') ticket.state = is;
    link.is = is;
  }
  const who = person(field(w, 'System.AssignedTo'));
  link.mine = Boolean(who) && isMe(me, who);
  link.other = who && !link.mine ? who : undefined;
  if (link.other && ticket.state !== link.is) {
    news.push(`${ticket.key} is with ${link.other} now, so its state here follows the board again (${link.is}). If it was built here already, the developer agrees with them who finishes it`);
    ticket.state = link.is;
  }
  await newComments(t, ticket.key, link, !known, news);
}

async function newComments(t, name, link, first, news) {
  const all = await getComments(t, link.id);
  const fresh = all.filter((c) => c.id > (link.comment ?? 0) && !(link.own ?? []).includes(c.id));
  if (all.length) link.comment = Math.max(...all.map((c) => c.id));
  if (first && name === 'the work item') return; // the story already shows them
  for (const c of fresh) news.push(`comment on ${name} by ${c.by ?? '?'}: ${c.text}`);
}

async function takePullRequest(t, repo, config, item, news) {
  if (!item.pr) {
    if (ENDS.includes(item.stage) || !ownBranch(repo, config, item)) return;
    const q = `?searchCriteria.status=active&searchCriteria.sourceRefName=${encodeURIComponent(`refs/heads/${repo.branch}`)}`;
    const r = await api(t, `/_apis/git/repositories/${encodeURIComponent(t.repository)}/pullrequests${q}`, { project: true });
    const found = (r.value ?? []).find((p) => p.sourceRefName === `refs/heads/${repo.branch}`);
    if (!found) return;
    const s = summarizePr(found, t);
    // A branch with another name may hold a pull request of its own, such as a release.
    if (!named(repo.branch, item.id)) {
      const linked = await api(t, `${prPath(t, s.id)}/workitems`, { project: true }).catch(() => ({ value: [] }));
      if (!(linked.value ?? []).some((w) => String(w.id) === item.id)) {
        if (item.board.foreign !== s.id) news.push(`pull request ${s.id} "${s.title}" is open for this branch, but not linked to this work item, so it is left alone. Link them on Azure DevOps if they belong together`);
        item.board.foreign = s.id;
        return;
      }
    }
    item.pr = { id: s.id, url: s.url, draft: s.draft, title: null, desc: hash(found.description) };
    item.branch = repo.branch;
    news.push(`pull request ${s.id} exists already for this branch; the text written here will replace its text`);
    return;
  }
  const p = await api(t, prPath(t, item.pr.id), { project: true });
  item.pr.draft = Boolean(p.isDraft);
  if (!item.pr.draft) delete item.pr.held;
  if (p.title !== item.pr.title) item.pr.title = null; // somebody chose another title, and it stays
  if (item.pr.desc !== hash(p.description)) {
    const mine = prText(item, readDocs(repo, item)).split('\n').map((l) => l.trim());
    const added = String(p.description ?? '').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('|') && !mine.includes(l)).join(' / ');
    news.push(`the text of pull request ${item.pr.id} was edited there, and the next publish replaces it. Take over what should stay${added ? `: "${added.slice(0, 600)}"` : ''}`);
    item.pr.desc = hash(p.description);
  }
  if (p.status === 'abandoned' && item.stage !== 'cancelled') {
    const lost = item.replies.filter((r) => !r.sent).length;
    news.push(`pull request ${item.pr.id} was abandoned; a new one can be raised${lost ? `. ${lost} waiting answer(s) to its comments are dropped` : ''}`);
    closePr(item);
  } else if (p.status === 'completed' && !ENDS.includes(item.stage)) {
    const left = blockers(item, 'done');
    news.push(`pull request ${item.pr.id} is merged, so this work item is done${left.length ? `. Still open: ${left.join('; ')}. Propose a new work item for what is left` : ''}`);
    item.stage = 'done';
    item.board.want = 'done';
  }
}
const ENDS = ['done', 'cancelled'];
// Answers belong to the comments of one pull request, and don't move to the next.
function closePr(item) { item.pr = null; item.replies = item.replies.filter((r) => r.sent); }

// Pull request, votes, checks and the comments that still wait for an answer.
export async function review(item) {
  const t = target({});
  if (!item.pr) throw new Error('there is no pull request yet');
  const p = await api(t, prPath(t, item.pr.id), { project: true });
  let checks;
  await prCommands.checks(t, { _: ['pr', 'checks', item.pr.id] }, { api, print: (r) => { checks = r; } });
  const threads = await openThreads(t, item);
  return { pr: summarizePr(p, t), checks, threads };
}

async function openThreads(t, item) {
  const r = await api(t, `${prPath(t, item.pr.id)}/threads`, { project: true });
  return (r.value ?? []).map(summarizeThread).filter((th) => th && ['active', 'pending'].includes(th.status));
}

// ---------- write ----------

function conflicts(item) {
  const names = [item.board.spec?.conflict && 'the spec', ...item.tickets.filter((x) => x.board?.conflict).map((x) => x.key)].filter(Boolean);
  return names.length ? `${names.join(', ')} changed both on the board and here. Show the developer both versions, then: refresh --take board|mine` : '';
}

// The commits a publish sends, after checking that it is allowed to send at all.
export function outgoing(repo, config, item, ops, args) {
  const both = conflicts(item);
  if (both) throw new Error(both);
  const own = ownBranch(repo, config, item);
  if (!own && (args.push || ops.some((o) => o.op === 'pr-create'))) {
    throw new Error(`"${repo.branch || 'no branch'}" is not the branch of work item ${item.id}. Switch to ${item.branch ?? `wi/${item.id}-<short-name>`} first`);
  }
  const most = prLimit(item);
  const long = ops.find((o) => /^pr-(create|update)$/.test(o.op) && o.text.length > most);
  if (long) throw new Error(`the pull request text has ${long.text.length} characters, and at most ${most} fit: shorten it`);
  const commits = own ? toPush(repo, config) : item.branch ? toPush(repo, config, item.branch) : null;
  if (args.push) return commits;
  // Without the commits, a reviewer would read about something that isn't there, or merge the old version.
  if (commits?.commits && ops.some((o) => ['pr-create', 'pr-update', 'pr-ready'].includes(o.op) || (o.op === 'reply' && o.ref.state === 'fixed'))) {
    throw new Error(`the branch has commits that are not on the remote; ${own ? '' : `switch to ${item.branch} and `}use: publish --push`);
  }
  return null;
}

function push(repo, p) {
  try {
    execFileSync('git', ['push', '-u', 'origin', p.branch], { cwd: repo.cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  } catch (err) { throw new Error(`the push failed, and nothing else was sent:\n${String(err.stderr || err.message).trim()}`); }
  return `${p.commits ?? ''} commit(s) on ${p.branch}`.trim();
}

// Sends what waits, one step at a time, and saves after each, so that a second run continues where the first stopped.
export async function publish(repo, config, item, args = {}) {
  const t = target({});
  const which = (o) => o.ref ?? o.label;
  const ops = pending(item, readDocs(repo, item));
  const planned = new Set(ops.map(which));
  const sent = [];
  const commits = outgoing(repo, config, item, ops, args);
  if (commits) {
    const what = push(repo, commits);
    sent.push(what);
    Object.assign(item, { branch: repo.branch, pushed: true });
    saveItem(repo, item, `pushed ${what}`);
  }

  const write = writer(t, repo, config, item);
  for (;;) {
    // Again after each step: a new spec, for example, gives the pull request text its link.
    const p = pending(item, readDocs(repo, item)).find((o) => planned.has(which(o)));
    if (!p) return sent;
    planned.delete(which(p));
    try { await write[p.op](p, item.tickets.find((x) => x.key === p.key)); } catch (err) {
      // The step may have arrived although its answer got lost. refresh finds a spec or ticket that was made.
      if (/^(cannot reach|HTTP 5)/.test(err.message)) err.message += `\nIt is not certain whether this step arrived: ${p.label}. Run refresh first, then publish again${p.op === 'comment' ? '; look on the board whether the comment is there, and drop it here if it is' : ''}`;
      throw err;
    }
    sent.push(p.label);
    saveItem(repo, item, `sent ${p.label}`);
  }
}

function writer(code, repo, config, item) {
  const b = item.board;
  const t = boardOf(code, b);
  const patch = (id, ops) => api(t, `/_apis/wit/workitems/${id}`, { method: 'PATCH', body: ops, patch: true });
  const create = (title, md, tag, extra = []) => api(t, `/_apis/wit/workitems/$${encodeURIComponent(config.ticketType)}`, {
    method: 'POST', project: true, patch: true,
    body: [fieldOp('title', title.slice(0, 255)), fieldOp('description', mdToHtml(md)), fieldOp('area', b.area), fieldOp('iteration', b.iteration),
      fieldOp('tags', mergeTags('', [tag])), relationOp(t.org, 'parent', b.id), ...extra].filter((o) => o.value !== undefined),
  });
  const written = (link, w, md) => Object.assign(link, { id: w.id, html: hash(description(w)), sent: hash(md) });
  const comment = async (link, md) => {
    const c = await api(t, `/_apis/wit/workItems/${link.id}/comments`, { method: 'POST', body: { text: mdToHtml(md) }, project: true, version: '7.1-preview.4' });
    (link.own ??= []).push(c.id);
  };
  const idOf = (key) => item.tickets.find((x) => x.key === key)?.board?.id;
  const updatePr = (body) => api(code, prPath(code, item.pr.id), { method: 'PATCH', body, project: true });
  const readPr = () => api(code, prPath(code, item.pr.id), { project: true });
  const ownerOf = async (id) => { const [now] = await getItems(t, [id], { relations: false }); const who = person(field(now, 'System.AssignedTo')); return { who, me: Boolean(who) && isMe(await whoami(t), who) }; };
  const deps = (print) => ({ api, whoami, print, readRaw: (a, n) => a[n] });
  const assignMe = async () => { const me = await whoami(t); return fieldOp('assigned', me.email || me.name); };

  return {
    async 'state-story'() {
      const ops = [];
      if (b.want !== b.is) ops.push(fieldOp('state', b.want === 'todo' && b.state ? b.state : await toBoard(t, config, b.type, b.want)));
      const owner = await ownerOf(b.id);
      if (b.want === 'doing') {
        if (owner.who && !owner.me && owner.who !== b.takeover) throw new Error(`the work item is assigned to ${owner.who} now, so it was not claimed. Ask the developer whether to take it over (start ${item.id} --claim) or to leave it with them (refresh)`);
        if (!owner.me) { ops.push(await assignMe()); b.gave = true; }
      }
      if (b.want === 'todo' && owner.who && !owner.me) throw new Error(`the work item is with ${owner.who} now, so its state was not changed. Run refresh, and tell the developer`);
      if (b.want === 'todo' && b.gave && owner.me) ops.push(fieldOp('assigned', ''));
      await patch(b.id, ops);
      b.is = b.want;
      // It is sent once: what others change later is news, and not changed back.
      if (b.want === 'doing') Object.assign(b, { mine: true, other: undefined, claimed: true }); else delete b.want;
    },
    async 'state-spec'() {
      const state = { done: 'done', cancelled: 'removed' }[item.stage] ?? 'todo';
      await patch(b.spec.id, [fieldOp('state', await toBoard(t, config, config.ticketType, state))]);
      b.spec.is = state;
    },
    async 'create-spec'(p) { b.spec = written({ is: 'todo' }, await create(`SPEC: ${item.title}`, p.text, TAGS.spec), p.text); },
    async 'update-spec'(p) { await unchanged(t, b.spec, 'the spec'); written(b.spec, await patch(b.spec.id, [fieldOp('description', mdToHtml(p.text))]), p.text); },
    async change(p) { await comment(b.spec?.id ? b.spec : b, changeText(p.ref)); p.ref.sent = true; },
    async comment(p) { await comment(p.on === 'story' ? b : item.tickets.find((x) => x.key === p.on).board, p.text); p.ref.sent = true; },
    async 'create-ticket'(p, ticket) {
      const after = ticket.after.filter(idOf);
      ticket.board = written({ is: 'todo', title: ticket.title, after }, await create(ticket.title, p.text, TAGS.ticket, after.map((k) => relationOp(t.org, 'blocked-by', idOf(k)))), p.text);
      if (!item.pr) return;
      saveItem(repo, item); // the ticket exists, whatever happens to the link
      try {
        const { repository } = await readPr();
        const url = `vstfs:///Git/PullRequestId/${repository.project.id}%2F${repository.id}%2F${item.pr.id}`;
        await patch(ticket.board.id, [{ op: 'add', path: '/relations/-', value: { rel: 'ArtifactLink', url, attributes: { name: 'Pull Request' } } }]);
      } catch { /* the pull request then doesn't list this ticket; its text and commits still name it */ }
    },
    async 'update-ticket'(p, ticket) {
      await unchanged(t, ticket.board, p.key);
      written(ticket.board, await patch(ticket.board.id, [fieldOp('title', ticket.title), fieldOp('description', mdToHtml(p.text))]), p.text);
      ticket.board.title = ticket.title;
    },
    async 'order-ticket'(p, ticket) {
      const [now] = await getItems(t, [ticket.board.id]);
      const known = new Set(item.tickets.map((x) => x.board?.id).filter(Boolean));
      const want = new Set(ticket.after.map(idOf).filter(Boolean));
      const links = (now.relations ?? []).map((r, i) => ({ i, id: r.rel === LINKS['blocked-by'] ? relId(r) : null })).filter((r) => known.has(r.id));
      const ops = [{ op: 'test', path: '/rev', value: now.rev }, ...links.filter((r) => !want.has(r.id)).reverse().map((r) => ({ op: 'remove', path: `/relations/${r.i}` })),
        ...[...want].filter((id) => !links.some((r) => r.id === id)).map((id) => relationOp(t.org, 'blocked-by', id))];
      if (ops.length > 1) await patch(ticket.board.id, ops);
      ticket.board.after = [...ticket.after];
    },
    async 'state-ticket'(p, ticket) {
      const ops = [fieldOp('state', await toBoard(t, config, config.ticketType, ticket.state))];
      const owner = await ownerOf(ticket.board.id);
      if (owner.who && !owner.me) throw new Error(`${p.key} is assigned to ${owner.who} on the board now, so its state was not changed. Run refresh, and tell the developer`);
      if (['doing', 'done'].includes(ticket.state)) {
        if (!owner.who) ops.push(await assignMe());
        ticket.board.mine = true;
      }
      if (ticket.state === 'todo' && owner.me) ops.push(fieldOp('assigned', ''));
      await patch(ticket.board.id, ops);
      ticket.board.is = ticket.state;
    },
    async 'pr-create'(p) {
      const links = [b.id, b.spec?.id, ...item.tickets.filter((x) => x.state !== 'removed').map((x) => x.board?.id)].filter(Boolean).map(String);
      let made;
      await prCommands.create(code, { _: ['pr', 'create'], source: repo.branch, target: config.base, title: prTitle(item), description: p.text, 'work-item': links }, deps((r) => { made = r; }));
      item.pr = { id: made.id, url: made.url, draft: false, sent: hash(p.text), title: prTitle(item) };
      item.pr.desc = hash((await readPr()).description);
    },
    async 'pr-update'(p) {
      if (hash((await readPr()).description) !== item.pr.desc) throw new Error('the pull request text was edited on Azure DevOps meanwhile; run refresh and look at it first');
      const title = renamed(item) ? { title: prTitle(item) } : {};
      await updatePr({ description: p.text, ...title });
      Object.assign(item.pr, { sent: hash(p.text), desc: hash((await readPr()).description), ...title });
    },
    async 'pr-draft'() { await updatePr({ isDraft: true }); Object.assign(item.pr, { draft: true, held: true }); },
    async 'pr-ready'() { await updatePr({ isDraft: false }); Object.assign(item.pr, { draft: false, held: undefined }); },
    async 'pr-abandon'() { await updatePr({ status: 'abandoned' }); closePr(item); },
    async reply(p) {
      const { ref } = p;
      if (!ref.posted) {
        await prCommands.reply(code, { _: ['pr', 'reply', item.pr.id, ref.thread], text: p.text }, { ...deps(silent.print), readRaw: (a) => a.text });
        ref.posted = true;
        saveItem(repo, item); // so that it isn't posted twice if the next step fails
      }
      await prCommands['thread-status'](code, { _: ['pr', 'thread-status', item.pr.id, ref.thread, ref.state] }, deps(silent.print));
      ref.sent = true;
    },
  };
}

// An update replaces the whole text, so check first that nobody else changed it meanwhile.
async function unchanged(t, link, name) {
  const [now] = await getItems(t, [link.id], { relations: false });
  if (link.html && hash(description(now)) !== link.html) throw new Error(`${name} was changed on the board meanwhile; run refresh and look at it first`);
}

// ---------- merge ----------

// What a merge may still send on its way: it changes nothing that a reviewer has to look at first.
const ON_THE_WAY = ['pr-update', 'state-story', 'state-ticket', 'update-ticket', 'order-ticket', 'update-spec', 'change', 'comment'];

// Why a merge would be refused, as far as that is known without asking the server.
export function mergeBlockers(repo, config, item, ops) {
  if (item.stage === 'done') return [];
  const why = item.pr ? blockers(item, 'done') : ['there is no pull request'];
  if (conflicts(item)) why.push(conflicts(item));
  if (item.pr?.draft && !item.pr.held) why.push(`pull request ${item.pr.id} is a draft. The developer marks it as ready on Azure DevOps, then: refresh`);
  if (why.length) return why;
  const first = ops.filter((o) => !ON_THE_WAY.includes(o.op)).map((o) => o.label);
  if (ownBranch(repo, config, item) && toPush(repo, config)) first.unshift('commits');
  return first.length ? [`publish --push first (${first.join('; ')}), so that reviewers can look at it`] : [];
}

// Merges when everything agreed is proven and the server's own policies are met, then finishes the board.
export async function merge(repo, config, item, strategy) {
  if (!MERGES.includes(strategy)) throw new Error(`--strategy is one of: ${MERGES.join(', ')}. The developer chooses it`);
  const t = target({});
  const news = await refresh(repo, config, item);
  saveItem(repo, item, news.length ? 'refreshed' : undefined);
  if (item.stage === 'done') return { news, sent: await publish(repo, config, item) };
  if (news.length) throw new Error(`not merged, because something changed since the developer last looked:\n${news.map((n) => `- ${n}`).join('\n')}\nTell them, then merge again`);
  const why = mergeBlockers(repo, config, item, pending(item, readDocs(repo, item)));
  if (why.length) throw new Error(`not merged: ${why.join('; ')}`);
  const { pr, threads, checks } = await review(item);
  if (pr.draft) throw new Error('not merged: the pull request is a draft');
  if (threads.length) throw new Error(`not merged: ${threads.length} review comment(s) open: ${threads.map((x) => x.id).join(', ')}`);
  const red = checks.filter((c) => c.blocking && !['approved', 'notApplicable'].includes(c.status));
  if (red.length) throw new Error(`not merged: ${red.map((c) => `${c.policy} is ${c.status}`).join('; ')}`);
  const built = git(repo.cwd, 'rev-parse', '--verify', '--quiet', `refs/heads/${pr.source}`);
  if (built !== pr.head) throw new Error(`not merged: the pull request holds ${String(pr.head).slice(0, 8)}, but ${built ? `${built.slice(0, 8)} was built and checked here` : `the branch ${pr.source} is not here`}. Somebody else pushed: git pull, look at the change, and check again`);
  const before = await publish(repo, config, item);

  await prCommands.complete(t, { _: ['pr', 'complete', item.pr.id], merge: strategy, head: pr.head }, { api, print: () => {} });
  let p;
  for (let i = 0; i < 15; i++) { // the server merges in the background
    p = await api(t, prPath(t, item.pr.id), { project: true });
    if (p.status !== 'active' || ['conflicts', 'failure', 'rejectedByPolicy'].includes(p.mergeStatus)) break;
    await seconds(2);
  }
  if (p.status !== 'completed') throw new Error(`the merge was asked for, but pull request ${item.pr.id} is still "${p.status}" (${p.mergeStatus ?? 'no answer yet'}). Look at it, then: refresh`);
  item.stage = 'done';
  item.board.want = 'done';
  saveItem(repo, item, `merged pull request ${item.pr.id} (${strategy})`);
  return { news: [], sent: [...before, `pull request ${item.pr.id} merged`, ...await publish(repo, config, item)] };
}

