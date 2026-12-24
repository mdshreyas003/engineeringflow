// The rules of the flow (docs/flow-model.md), without files or network: agreed points and their revisions, what covers
// and proves them, when a stage may be entered, and what waits to be sent. Everything else asks this file.

import { createHash } from 'node:crypto';
import { cells } from '../ado/lib.mjs';

export const STAGES = ['shape', 'plan', 'build', 'deliver', 'done'];
export const ENDED = ['done', 'cancelled'];
export const ASPECTS = ['concepts', 'domain', 'behaviour', 'ui', 'architecture'];
export const LEVELS = ['known', 'agree', 'research', 'none'];
export const RESULTS = ['pass', 'fail', 'not-checked'];
export const SOURCES = ['review', 'check', 'ci', 'merge', 'comment'];
export const REPLY_STATES = ['fixed', 'closed', 'wontFix', 'byDesign', 'pending'];
const ASPECT_OF = { D: 'domain', B: 'behaviour', UI: 'ui', A: 'architecture' };

export const hash = (text) => createHash('sha256').update(String(text ?? '').trim()).digest('hex').slice(0, 16);
const fail = (message) => { throw new Error(message); };

export const newItem = (id, title) => ({
  id: String(id), title, stage: 'shape', clock: 0, aspects: {}, points: {}, tickets: [], findings: [], results: {}, changes: [], comments: [], replies: [], log: [],
});

// Order matters more than time: a check counts only when it came after the last change to what it checked.
const tick = (item) => (item.clock += 1);

// ---------- the agreement ----------

const LABEL = '\\**((D|B|UI|A)-[1-9]\\d*)(?:\\s+r(\\d+))?\\s*(?:\\((assumed|withdrawn)\\))?\\**\\s*';
const BULLET = new RegExp(`^([-*]\\s+)${LABEL}:\\**\\s*(.*)$`);
const ROW = new RegExp(`^(\\s*\\|\\s*)${LABEL}(\\|.*)$`);
const STRAY = /^\s*(?:[-*+]|\d+[.)]|\|)\s*(?:\[[ x]\]\s*)?[`*_(]*(?:D|B|UI|A)-\d+\b|^\s*(?:#+\s+)?[`*_]*(?:D|B|UI|A)-\d+(?:\s+r\d+)?(?:\s*\([^)]*\))?[`*_]*:/i;
const NO_COLON = /^[-*]\s+\**(?:D|B|UI|A)-\d+\b/;

export const label = (id, rev) => (rev > 1 ? `${id} r${rev}` : id);
const plain = (text) => text.replace(/\s+/g, ' ').trim();

// Reads the numbered points of an agreement. Testing says how points are checked, so what stands there defines none.
export function parseAgreement(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const found = new Map();
  const stray = []; // what looks like a point, but isn't written as one
  let last = null;
  let code = false;
  let testing = 0; // the level of the Testing heading while inside that section
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) code = !code;
    if (code) continue;
    const heading = line.match(/^(#+)\s+(.*)/);
    if (heading) {
      last = null;
      if (/^testing\b/i.test(heading[2])) testing = heading[1].length;
      else if (heading[1].length <= testing) testing = 0;
    }
    if (heading && !testing && STRAY.test(line)) stray.push(plain(line));
    if (testing || heading) continue;
    const bullet = line.match(BULLET);
    const m = bullet ?? line.match(ROW);
    if (m) {
      const [, prefix, id, , rev, flag, rest] = m;
      if (found.has(id)) fail(`${id} stands there twice; give each point its own number`);
      const words = bullet ? rest : cells(rest).filter(Boolean).join(' → ');
      last = { id, rev: Number(rev) || 1, flag, text: plain(words), line: i, write: (r) => (bullet ? `${prefix}${label(id, r)}${flag ? ` (${flag})` : ''}: ${rest}` : `${prefix}${label(id, r)}${flag ? ` (${flag})` : ''} ${rest}`) };
      if (!last.text) fail(`${id} has no text`);
      found.set(id, last);
      if (!bullet) last = null;
    } else if (NO_COLON.test(line)) fail(`write a point as "- B-1: <text>", with the colon: ${plain(line).slice(0, 60)}`);
    else if (/^\s+(?:[-*+]|\d+[.)])\s/.test(line) && last) fail(`${last.id} has a list below it; write it in one piece, or split it into more points`);
    else if (STRAY.test(line)) { stray.push(plain(line)); last = null; }
    else if (last && line.trim() && !/^\s*(?:[-*+]\s|\d+[.)]\s|\|)/.test(line)) last.text = plain(`${last.text} ${line}`); // Markdown continues the point too
    else last = null;
  }
  return { lines, found, stray };
}

// What is easy to overlook in an agreement, because nothing after this stage would ever look at it.
export function overlooked(text) {
  const { found, stray } = parseAgreement(text);
  const at = new Set([...found.values()].map((p) => p.line));
  const out = ['Goal', 'Left out'].filter((w) => !new RegExp(`^\\**${w}\\**:`, 'im').test(text)).map((w) => `"${w}:" is missing`);
  let name = null;
  let words = false;
  let level = 0;
  const end = () => { if (name && words) out.push(`"${name}" has text but no numbered point, so nobody will build or check it`); };
  for (const [i, line] of String(text).split('\n').entries()) {
    const heading = line.match(/^(##+)\s+(.*)/);
    if (heading && name && heading[1].length > level) continue; // a part of the same section
    if (heading) { end(); level = heading[1].length; name = /^(concepts|domain|behaviou?r|ui|architecture)\b/i.test(heading[2]) ? heading[2] : null; words = false; }
    else if (at.has(i)) name = null;
    else if (line.trim()) words = true;
  }
  end();
  for (const line of stray) out.push(`"${line.slice(0, 60)}" is not read as a point. Write it as "- B-1: <text>", or as a table row "| UI-1 | ...", without indentation or other marks`);
  return out;
}

// Takes over a new text of the agreement. A point that was agreed and now means something else gets a new revision, with the
// reason. Returns the text with the right revisions in it, and what changed.
// "trust" takes the text as agreed elsewhere; "board" says that it comes from there, where a revision may be ahead of this record.
export function applyAgreement(item, text, { because, wording = [], by, trust = false, board = false } = {}) {
  const { lines, found } = parseAgreement(text);
  for (const id of wording) if (!found.has(id)) fail(`--wording ${id}: there is no such point`);
  const missing = Object.keys(item.points).filter((id) => !found.has(id) && (item.points[id].agreed || item.points[id].rev > 1));
  if (missing.length) fail(`${missing.join(', ')} is missing. An agreed point is not deleted: keep its line and mark it, for example "- ${missing[0]} (withdrawn): <text>"`);

  const next = {};
  const news = [];
  const unexplained = [];
  const changes = [...item.changes];
  for (const p of found.values()) {
    const old = item.points[p.id];
    const now = { rev: old?.rev ?? (trust ? p.rev : 1), text: p.text, agreed: old?.agreed ?? false };
    if (p.flag === 'assumed') now.assumed = true;
    if (p.flag === 'withdrawn') now.withdrawn = true;
    const same = old && old.text === now.text && Boolean(old.withdrawn) === Boolean(now.withdrawn);
    const open = changes.findLast((c) => c.point === p.id);
    if (!old && p.flag === 'withdrawn' && !trust && !board) fail(`${p.id} was never agreed; leave it out instead of withdrawing it`);
    if (!old && item.agreed) {
      if (because) { changes.push({ point: p.id, to: now.rev, now: now.text, because, by }); news.push(`${p.id} is new`); } else unexplained.push(`${p.id} is new`);
    } else if (old && !same && old.agreed) {
      if (wording.includes(p.id) && Boolean(old.withdrawn) === Boolean(now.withdrawn)) news.push(`${p.id} is worded better and keeps its revision`);
      else if (because) {
        const ahead = board && p.rev > old.rev; // revised there, with the reason in a comment
        now.rev = ahead ? p.rev : old.rev + 1;
        now.agreed = false;
        changes.push({ point: p.id, from: old.rev, to: now.rev, was: old.text, wasWithdrawn: old.withdrawn, now: now.text, withdrawn: now.withdrawn, because, by, ...(ahead ? { sent: true } : {}) });
        news.push(`${p.id} ${now.withdrawn ? 'is withdrawn' : 'changed'} (r${now.rev})`);
      } else unexplained.push(`${p.id} ${now.withdrawn ? 'is withdrawn' : 'changed'}`);
    } else if (old && !same && open && open.to === old.rev) {
      // Still being discussed: the same change goes on, or is taken back.
      if (open.was === now.text && Boolean(open.wasWithdrawn) === Boolean(now.withdrawn)) {
        changes.splice(changes.indexOf(open), 1);
        now.rev = open.from;
        now.agreed = true;
        news.push(`${p.id} stays as it was`);
      } else {
        changes[changes.indexOf(open)] = { ...open, now: now.text, withdrawn: now.withdrawn, because: because ?? open.because, sent: undefined };
        news.push(`${p.id} (r${now.rev}) has a new text`);
      }
    }
    next[p.id] = now;
    lines[p.line] = p.write(now.rev);
  }
  if (unexplained.length) {
    fail(`${unexplained.join(', ')} after it was agreed. If that is what the developer decided, add --because "<what turned out to be wrong or missing>".`
      + ' If only the words are better, and every test and check would still have the same outcome, add --wording <ids>.');
  }
  // A point that keeps changing shows that the idea behind it isn't clear yet.
  const unclear = [];
  for (const id of found.keys()) {
    const n = changes.filter((c) => c.point === id && c.from).length;
    if (n >= 3 && n > item.changes.filter((c) => c.point === id && c.from).length) unclear.push(id);
  }
  item.points = next;
  item.changes = changes.filter((c) => next[c.point]);
  for (const id of unclear) {
    const aspect = ASPECT_OF[id.split('-')[0]];
    item.aspects[aspect] = { level: 'research', researched: true };
    news.push(`${id} changed for the third time, so ${aspect} is open again: look into the idea behind it`);
  }
  if (news.some((n) => /new$|withdrawn|changed|new text/.test(n)) && item.agreed && !ENDED.includes(item.stage)) {
    if (item.stage !== 'shape') news.push('back in shape');
    item.stage = 'shape';
  }
  return { text: lines.join('\n').trim(), news };
}

// ---------- tickets, findings, results ----------

export const active = (item) => item.tickets.filter((t) => t.state !== 'removed');
export const openTickets = (item) => active(item).filter((t) => t.state !== 'done');
export const ownTicket = (item) => { const a = active(item); return a.length === 1 && a[0].self ? a[0] : null; };
export const openFindings = (item) => item.findings.filter((f) => f.state === 'open');

// A withdrawn point still matters when code for it may exist: a ticket takes it out, and a check confirms it.
const started = (item, id) => active(item).some((t) => t.state !== 'todo' && t.covers[id] !== undefined);
export const needed = (item) => Object.keys(item.points).filter((id) => !item.points[id].withdrawn || started(item, id));
const coveredBy = (item, id, tickets) => tickets.some((t) => t.covers[id] === item.points[id]?.rev);
export const uncovered = (item) => needed(item).filter((id) => !coveredBy(item, id, active(item)));
export const unbuilt = (item) => needed(item).filter((id) => !coveredBy(item, id, active(item).filter((t) => t.state === 'done')));

// missing | outdated | open (failed or not checked, and nobody accepted that) | ok
export function resultState(item, id) {
  const r = item.results[id];
  if (!r) return 'missing';
  if (r.rev !== item.points[id].rev || r.at < (item.points[id].touched ?? 0)) return 'outdated';
  return r.result === 'pass' || r.accepted ? 'ok' : 'open';
}
export const unproven = (item) => needed(item).filter((id) => resultState(item, id) !== 'ok');

const touch = (item, ids) => { const at = tick(item); for (const id of ids) if (item.points[id]) item.points[id].touched = at; };

export function setTicketState(item, ticket, state) {
  if (ticket.board?.other) fail(`${ticket.key} is taken by ${ticket.board.other}. Agree it with them; when they change it on the board, refresh sees it`);
  if (state === ticket.state && !(state === 'doing' && ticket.again)) return;
  if (ticket.state === 'done') fail(`${ticket.key} is done and stays as it is. New work gets a new ticket: ticket add`);
  if (ticket.state === 'removed') fail(`${ticket.key} was removed; add a new ticket instead`);
  if (state === 'doing') {
    const wait = ticket.after.filter((k) => openTickets(item).some((x) => x.key === k));
    if (wait.length) fail(`${ticket.key} waits for ${wait.join(', ')}`);
    touch(item, ticket.again ?? Object.keys(ticket.covers));
    delete ticket.again;
  }
  if (state === 'done') {
    if (ticket.state !== 'doing') fail(`${ticket.key} was not started: set it to doing first`);
    if (ticket.again) fail(`${ticket.again.join(', ')} changed while ${ticket.key} was in progress. Start with its test again: --state doing, then build it`);
    const loose = openFindings(item);
    if (loose.length) fail(`open findings: ${loose.map((f) => f.id).join(', ')}. Fix or decline them first`);
  }
  ticket.state = state;
}

export function addFinding(item, { from, text, touches = [], thread }) {
  if (!SOURCES.includes(from)) fail(`--from is one of: ${SOURCES.join(', ')}`);
  for (const id of touches) if (!item.points[id]) fail(`${id} is not an agreed point`);
  const f = { id: `F${item.findings.length + 1}`, from, text, touches, thread, state: 'open' };
  item.findings.push(f);
  if (item.stage === 'deliver') item.stage = 'build';
  return f;
}

export function closeFinding(item, id, { fixed, declined, touches = [] }) {
  const f = item.findings.find((x) => x.id === id) ?? fail(`there is no finding ${id}`);
  if (Boolean(fixed) === Boolean(declined)) fail('use --fixed "<what changed>" or --declined "<why not>"');
  for (const p of touches) if (!item.points[p]) fail(`${p} is not an agreed point`);
  f.touches = [...new Set([...f.touches, ...touches])];
  f.state = fixed ? 'fixed' : 'declined';
  f.note = fixed ?? declined;
  if (fixed) touch(item, f.touches);
  return f;
}

export function setResult(item, id, { result, how, accepted }) {
  const p = item.points[id] ?? fail(`${id} is not an agreed point; there are: ${Object.keys(item.points).join(', ') || 'none'}`);
  if (!RESULTS.includes(result)) fail(`the result is one of: ${RESULTS.join(', ')}`);
  if (!how) fail('--how says how it was checked, or why it could not be');
  item.results[id] = { result, how, accepted, rev: p.rev, at: tick(item) };
  const mine = openFindings(item).filter((f) => f.from === 'check' && f.point === id);
  if (result === 'fail' && !accepted) return mine[0] ?? Object.assign(addFinding(item, { from: 'check', text: how, touches: [id] }), { point: id });
  if (result !== 'not-checked' || accepted) for (const f of mine) Object.assign(f, { state: accepted ? 'declined' : 'fixed', note: accepted ? `accepted as a gap: ${accepted}` : 'checked again, passes now' });
  return null;
}

// ---------- stages ----------

export const openAspects = (item) => ASPECTS.filter((a) => {
  const x = item.aspects[a];
  return !x || (['agree', 'research'].includes(x.level) && !x.settled);
});

// The developer confirmed the agreement: its points are agreed, and open tickets follow their new revisions.
export function confirm(item) {
  const own = ownTicket(item);
  for (const [id, p] of Object.entries(item.points)) p.agreed = true;
  item.agreed = true;
  for (const t of openTickets(item)) {
    for (const id of Object.keys(t.covers)) {
      const p = item.points[id];
      if (!p || (p.withdrawn && t.state === 'todo' && !started(item, id))) delete t.covers[id];
      else if (t.covers[id] !== p.rev) {
        t.covers[id] = p.rev;
        if (t.state === 'doing') t.again = [...new Set([...(t.again ?? []), id])];
      }
    }
  }
  // Small work has no tickets of its own, so the work item itself is open again.
  if (own && uncovered(item).length) {
    const left = uncovered(item);
    for (const id of left) own.covers[id] = item.points[id].rev;
    if (own.state === 'done') own.state = 'doing';
    own.again = [...new Set([...(own.again ?? []), ...left])];
  }
}

// One small piece of work: the work item is its own ticket.
export function buildAsOnePiece(item) {
  const covers = Object.fromEntries(needed(item).map((id) => [id, item.points[id].rev]));
  item.tickets.push({ key: nextKey(item), title: item.title, covers, after: [], state: 'doing', self: true });
  touch(item, Object.keys(covers));
}
export const nextKey = (item) => `T${Math.max(0, ...item.tickets.map((t) => Number(t.key.slice(1)))) + 1}`;

// Why an item can't enter a stage yet. An empty list means it can. Going back is always possible.
export function blockers(item, stage) {
  const to = STAGES.indexOf(stage);
  if (to <= Math.max(0, STAGES.indexOf(item.stage))) return []; // a cancelled item can begin again with shape
  const why = [];
  if (openAspects(item).length) why.push(`not agreed yet: ${openAspects(item).join(', ')}`);
  if (!needed(item).length) why.push('the agreement has no numbered points (D-1, B-1, UI-1, A-1)');
  if (to >= 2 && uncovered(item).length) why.push(`no ticket covers ${labels(item, uncovered(item))} (add one, or mark the point as withdrawn if it isn't wanted now)`);
  if (to >= 3) {
    if (openTickets(item).length) why.push(`tickets not done: ${openTickets(item).map((t) => t.key).join(', ')}`);
    else if (!uncovered(item).length && unbuilt(item).length) why.push(`not built: ${labels(item, unbuilt(item))}`);
    if (openFindings(item).length) why.push(`open findings: ${openFindings(item).map((f) => f.id).join(', ')}`);
    if (item.storyChanged) why.push('the story was changed since it was read; the developer decides whether that touches a point, then: seen');
  }
  if (to >= 4 && unproven(item).length) why.push(`no valid result for ${unproven(item).map((id) => `${label(id, item.points[id].rev)} (${resultState(item, id)})`).join(', ')}`);
  return why;
}
export const labels = (item, ids) => ids.map((id) => label(id, item.points[id].rev)).join(', ');

export function nextTicket(item) {
  const free = openTickets(item).filter((t) => !t.board?.other);
  return free.find((t) => t.state === 'doing') ?? free.find((t) => !t.after.some((k) => openTickets(item).some((x) => x.key === k)));
}

export function nextStep(item, docs) {
  const open = openAspects(item);
  if (ENDED.includes(item.stage)) return pending(item, docs).length ? `publish ${item.id}` : `nothing; it is ${item.stage}. A later defect is a new work item`;
  if (item.storyChanged) return 'tell the developer what changed in the story and whether it touches an agreed point; change the agreement if it does, then: seen';
  if (item.stage === 'shape') {
    if (!docs.story) return 'ask the developer for the story and write it down';
    if (open.length) return `agree on ${open.join(', ')}`;
    if (!needed(item).length) return 'write the agreement with its numbered points';
    const then = structuredClone(item);
    confirm(then);
    const next = !active(item).length ? 'stage plan, or stage build for one small piece' : uncovered(then).length ? `stage plan, for a ticket that covers ${labels(then, uncovered(then))}` : 'stage build';
    return Object.values(item.points).some((p) => !p.agreed) ? `have the developer confirm the agreement, then: ${next}` : next;
  }
  if (item.stage === 'plan') return uncovered(item).length ? `make a ticket for ${labels(item, uncovered(item))}` : 'have the developer approve the plan, then: stage build';
  // Something can be open again after the building, for example when a colleague reopens a ticket on the board.
  if (item.stage === 'build' || (item.stage === 'deliver' && (openFindings(item).length || uncovered(item).length || openTickets(item).length))) {
    if (openFindings(item).length) return `fix ${openFindings(item).map((f) => f.id).join(', ')}`;
    if (uncovered(item).length) return `make a ticket for ${labels(item, uncovered(item))}`;
    const t = nextTicket(item);
    if (t?.again) return `${t.again.join(', ')} changed: start ${t.key} again with its test (ticket ${t.key} --state doing)`;
    if (t) return `${t.state === 'doing' ? 'continue' : 'build'} ${t.self ? 'the work item itself' : `${t.key} "${t.title}"`}`;
    return openTickets(item).length ? 'nothing is free: the open tickets are taken, or wait for one that is' : 'stage deliver';
  }
  if (item.stage === 'deliver') {
    if (unproven(item).length) return `check ${unproven(item).map((id) => `${label(id, item.points[id].rev)} (${resultState(item, id)})`).join(', ')}`;
    if (!docs.pr) return 'write the pull request text';
    if (!item.board || item.board.code === false) return 'hand over the pull request text, answer the review, and after the merge: stage done';
    if (item.pr?.draft && !item.pr.held) return 'the pull request is a draft: ask the developer to mark it as ready on Azure DevOps, then: refresh';
    return item.pr ? 'answer the review (review), then merge' : 'raise the pull request (publish --push)';
  }
  return 'nothing';
}

// ---------- texts ----------

const COVERS = /^\*\*Covers:\*\*[^\n]*\n*/m;
export const coversText = (t) => Object.entries(t.covers).map(([id, rev]) => label(id, rev)).join(', ') || '-';
export function ticketText(ticket, body) {
  const [first, ...rest] = String(body ?? '').trim().split(/\n+(?=\*\*Notes:\*\*)/);
  return [first, `**Covers:** ${coversText(ticket)}`, ...rest].filter(Boolean).join('\n\n').trim();
}
export const isTicketText = (text) => COVERS.test(String(text));
export const withoutCovers = (text) => String(text).replace(COVERS, '').trim();
export const readCovers = (text) => Object.fromEntries([...(String(text).match(COVERS)?.[0] ?? '').matchAll(/\b((?:D|B|UI|A)-\d+)(?:\s+r(\d+))?/g)].map((m) => [m[1], Number(m[2]) || 1]));

export function changeText(c) {
  if (!c.from) return `**${c.point} is new**\n\n**Now:** ${c.now}\n\n**Because:** ${c.because}${c.by ? `\n\n**Decided by:** ${c.by}` : ''}`;
  return `**${c.point} ${c.withdrawn ? 'withdrawn' : 'changed'} (r${c.to})**\n\n**Was:** ${c.was}\n\n${c.withdrawn ? '' : `**Now:** ${c.now}\n\n`}**Because:** ${c.because}${c.by ? `\n\n**Decided by:** ${c.by}` : ''}`;
}

// In a pull request, "<name>" outside of code would be taken for HTML and disappear.
const cell = (s) => String(s ?? '').replace(/\s*\n\s*/g, ' ').replace(/(?<!\\)\|/g, '\\|').replace(/`[^`]*`|</g, (m) => (m === '<' ? '&lt;' : m));
export const PR_LIMIT = 4000; // what Azure DevOps accepts

// Without a spec on the board, the pull request is the only place where the team can read what was agreed.
// Room is left for the number of a spec that is created together with the pull request.
export const prLimit = (item) => (item.board && item.board.code !== false ? PR_LIMIT - (item.board.spec?.id || !active(item).some((t) => !t.self) ? 0 : 40) : Infinity);

// The written explanation plus the results. When it gets too long, the table gives way before the explanation does: first the
// longest descriptions of how something was checked, then the points that passed.
export function prText(item, docs, limit = prLimit(item)) {
  const head = (docs.pr ?? '').trim();
  const ids = needed(item);
  if (!head || !ids.length) return head;
  const spec = item.board?.spec?.id;
  const rows = (list, most) => list.map((id) => {
    const p = item.points[id];
    const r = item.results[id];
    const state = resultState(item, id);
    let how = [r?.how, r?.accepted && `accepted: ${r.accepted}`].filter(Boolean).join('; ');
    if (state === 'outdated' || state === 'missing') how = '';
    if (how.length > most) how = `${how.slice(0, most - 3)}...`;
    const agreed = spec ? '' : ` ${cell(`${p.withdrawn ? '(withdrawn) ' : p.assumed ? '(assumed) ' : ''}${p.text}`)} |`;
    return `| ${label(id, p.rev)} |${agreed} ${state === 'missing' || state === 'outdated' ? 'not checked' : r.result.replace('-', ' ')} | ${cell(how)} |`;
  });
  const table = (list, most, note = '') => [head, '', spec ? `## Results (agreed points: #${spec})` : '## What was agreed, and the result', '',
    `| Point |${spec ? '' : ' Agreed |'} Result | How |`, `|---|${spec ? '' : '---|'}---|---|`, ...rows(list, most), ...(note ? ['', note] : [])].join('\n');
  const rest = ids.filter((id) => resultState(item, id) !== 'ok' || item.results[id].result !== 'pass');
  const passed = ids.filter((id) => !rest.includes(id));
  const note = `Checked and passed: ${labels(item, passed)}`;
  const texts = [Infinity, 240, 200, 160, 130, 100, 80, 60].map((most) => table(ids, most));
  texts.push(rest.length ? table(rest, 60, note) : `${head}\n\n## Results${spec ? ` (agreed points: #${spec})` : ''}\n\n${note}`);
  return texts.find((t) => t.length <= limit) ?? texts.at(-1);
}

// ---------- what waits to be sent ----------

export const prTitle = (item) => `${item.title} #${item.id}`;
export const renamed = (item) => Boolean(item.pr?.title) && item.pr.title !== prTitle(item); // a title that somebody chose there is null here, and stays

// While something agreed is not built yet, nobody should merge the open pull request.
const onHold = (item) => Object.values(item.points).some((p) => !p.agreed) || unbuilt(item).length > 0 || openTickets(item).length > 0;

// Everything that differs from the board, in the order it is sent. The guard uses the same list for its question.
export function pending(item, docs) {
  const b = item.board;
  if (!b) return [];
  const ops = [];
  const add = (op, text, more = {}) => ops.push({ op, label: text, ...more });
  const changed = (link, text) => link.sent !== hash(text);
  const comments = (on) => { for (const c of item.comments) if (!c.sent && c.on === on) add('comment', `a comment on ${on === 'story' ? 'the work item' : on}`, { on, text: c.text, ref: c }); };
  const settled = !['shape', 'plan'].includes(item.stage);

  if (b.want === 'doing' && !b.claimed && (b.is !== 'doing' || !b.mine)) add('state-story', 'the work item in progress, assigned to you');
  comments('story');
  const planned = active(item).filter((t) => !t.self);
  if (settled && item.stage !== 'cancelled' && docs.agreement && (b.spec?.id || planned.length)) {
    if (!b.spec?.id) add('create-spec', 'the spec', { text: docs.agreement });
    else {
      if (['removed', 'done'].includes(b.spec.is) && item.stage !== 'done') add('state-spec', 'the spec open again');
      if (changed(b.spec, docs.agreement)) add('update-spec', 'the changed spec', { text: docs.agreement });
    }
  }
  if (settled) {
    if (item.stage !== 'cancelled') for (const c of item.changes) if (!c.sent) add('change', `why ${label(c.point, c.to)} ${c.from ? (c.withdrawn ? 'is withdrawn' : 'changed') : 'is new'}`, { text: changeText(c), ref: c });
    for (const t of item.tickets.filter((x) => !x.self)) {
      const text = ticketText(t, docs[t.key]);
      if (t.state === 'removed') { if (t.board?.id && t.board.is !== 'removed') add('state-ticket', `${t.key} removed`, { key: t.key }); continue; }
      if (!t.board?.id && item.stage === 'cancelled') continue;
      if (!t.board?.id) add('create-ticket', `new ticket ${t.key} "${t.title}"`, { key: t.key, text });
      else if (t.state !== 'done' || t.board.is !== 'done') {
        if (changed(t.board, text) || t.board.title !== t.title) add('update-ticket', `the changed ticket ${t.key} "${t.title}"`, { key: t.key, text });
        if (t.board.after !== undefined && t.board.after.join() !== t.after.join()) add('order-ticket', `the order of ${t.key} (after ${t.after.join(', ') || 'none'})`, { key: t.key });
      }
      comments(t.key);
      if (t.state !== (t.board?.is ?? 'todo')) add('state-ticket', `${t.key} ${{ todo: 'given back', doing: 'in progress, assigned to you', done: t.board?.mine || t.board?.other ? 'done' : 'done, assigned to you' }[t.state]}`, { key: t.key });
    }
  }

  const pr = b.code === false ? { off: true } : item.pr; // the code may live somewhere else than the board
  const proven = item.stage === 'deliver' && !blockers({ ...item, stage: 'build' }, 'done').length;
  if (pr?.off) { /* handed over by the developer */ } else if (item.stage === 'cancelled') { if (pr) add('pr-abandon', `pull request ${pr.id} closed without merging`); } else if (!pr) {
    if (proven && docs.pr) add('pr-create', `the pull request "${prTitle(item)}"`, { text: prText(item, docs) });
  } else if (item.stage !== 'done') {
    if (proven && docs.pr && pr.sent !== hash(prText(item, docs))) add('pr-update', `the new text ${renamed(item) ? `and title "${prTitle(item)}" ` : ''}of pull request ${pr.id}`, { text: prText(item, docs) });
    if (onHold(item) && !pr.draft) add('pr-draft', `pull request ${pr.id} back to draft`);
    if (proven && pr.held && pr.draft) add('pr-ready', `pull request ${pr.id} ready for review`);
  }
  if (item.stage !== 'cancelled') for (const r of item.replies) if (!r.sent && pr?.id) add('reply', `the answer to review comment ${r.thread} (${r.state})`, { text: r.text, ref: r });
  if (item.stage === 'done' && b.spec?.id && b.spec.is !== 'done') add('state-spec', 'the spec done');
  if (item.stage === 'cancelled' && b.spec?.id && !['done', 'removed'].includes(b.spec.is)) add('state-spec', 'the spec removed');
  if (['done', 'todo'].includes(b.want) && b.want !== b.is && !(b.want === 'todo' && b.other)) add('state-story', b.want === 'done' ? 'the work item done' : `the work item no longer in progress${b.gave ? ', assigned to nobody' : ''}`);
  return ops;
}
