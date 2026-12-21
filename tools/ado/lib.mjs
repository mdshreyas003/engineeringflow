// Pure helpers for ado.mjs: no network, no file system. Tested by ado.test.mjs.

export const DONE_STATES = ['Done', 'Closed', 'Resolved', 'Removed'];

// Friendly link names -> Azure DevOps relation types, seen from the item the link is added to.
export const LINKS = {
  parent: 'System.LinkTypes.Hierarchy-Reverse',
  child: 'System.LinkTypes.Hierarchy-Forward',
  'blocked-by': 'System.LinkTypes.Dependency-Reverse', // the target is a predecessor
  blocks: 'System.LinkTypes.Dependency-Forward', // the target is a successor
  related: 'System.LinkTypes.Related',
};
const LINK_NAMES = Object.fromEntries(Object.entries(LINKS).map(([k, v]) => [v, k]));

// Field shorthands accepted by --field and shown by `show`.
export const FIELD_ALIASES = {
  title: 'System.Title',
  state: 'System.State',
  type: 'System.WorkItemType',
  description: 'System.Description',
  acceptance: 'Microsoft.VSTS.Common.AcceptanceCriteria',
  repro: 'Microsoft.VSTS.TCM.ReproSteps',
  area: 'System.AreaPath',
  iteration: 'System.IterationPath',
  assigned: 'System.AssignedTo',
  tags: 'System.Tags',
  priority: 'Microsoft.VSTS.Common.Priority',
  effort: 'Microsoft.VSTS.Scheduling.Effort',
  remaining: 'Microsoft.VSTS.Scheduling.RemainingWork',
  reason: 'System.Reason',
};
export const fieldName = (name) => FIELD_ALIASES[name] ?? name;

// Flags that take a value; listed ones may repeat and collect into arrays.
const VALUE_FLAGS = new Set(['org', 'project', 'repo', 'type', 'title', 'description', 'description-file',
  'acceptance', 'acceptance-file', 'text', 'file', 'format', 'parent', 'blocked-by', 'blocks', 'related', 'child',
  'area', 'iteration', 'state', 'assign', 'tags', 'add-tag', 'remove-tag', 'field', 'wiql', 'wiql-file', 'top',
  'fields', 'out', 'reason', 'source', 'target', 'reviewer', 'work-item', 'status', 'search', 'merge',
  'skip-tag', 'note', 'kind', 'slug', 'spec-task', 'task', 'pr', 'branch', 'older-than',
  'root', 'limit', 'stage', 'item', 'bytes', 'base', 'changed-files', 'adr', 'port', 'query', 'path',
  'ui', 'accept-gap']);
const REPEATABLE = new Set(['field', 'add-tag', 'remove-tag', 'blocked-by', 'blocks', 'related', 'child', 'reviewer',
  'work-item', 'task', 'skip-tag']);

export function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--') || a === '--') { args._.push(a); continue; }
    let key = a.slice(2);
    let value;
    const eq = key.indexOf('=');
    if (eq > 0) { value = key.slice(eq + 1); key = key.slice(0, eq); }
    if (VALUE_FLAGS.has(key)) {
      if (value === undefined) {
        if (i + 1 >= argv.length) throw new Error(`--${key} needs a value`);
        value = argv[++i];
      }
      if (REPEATABLE.has(key)) (args[key] ??= []).push(value);
      else args[key] = value;
    } else {
      if (value !== undefined) throw new Error(`--${key} takes no value`);
      args[key] = true;
    }
  }
  return args;
}

// "Name=value" -> [referenceName, value]
export function parseFieldArg(arg) {
  const i = arg.indexOf('=');
  if (i <= 0) throw new Error(`--field expects Name=value, got "${arg}"`);
  return [fieldName(arg.slice(0, i).trim()), arg.slice(i + 1)];
}

// Parse an Azure DevOps git remote into organization URL, project and repository.
export function parseRemote(url) {
  const u = String(url).trim();
  const dec = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
  const pick = (m) => m && { organization: `https://dev.azure.com/${m[1]}`, project: dec(m[2]), repository: dec(m[3]) };
  return pick(u.match(/^https:\/\/(?:[^@/]+@)?dev\.azure\.com\/([^/]+)\/([^/]+)\/_git\/([^/]+?)(?:\.git)?\/?$/))
    || pick(u.match(/^https:\/\/(?:[^@/]+@)?([^.]+)\.visualstudio\.com\/(?:DefaultCollection\/)?([^/]+)\/_git\/([^/]+?)(?:\.git)?\/?$/))
    || pick(u.match(/^(?:ssh:\/\/)?[^@]+@(?:ssh\.dev\.azure\.com|vs-ssh\.visualstudio\.com):v3\/([^/]+)\/([^/]+)\/([^/]+?)(?:\.git)?$/))
    || null;
}

// ---------- text ----------

const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function inline(s) {
  const codes = [];
  let out = escapeHtml(s).replace(/`([^`]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`);
  out = out
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=[\s).,;:!?]|$)/g, '$1<em>$2</em>');
  return out.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[i]}</code>`);
}

// Markdown -> the HTML Azure Boards rich-text fields store. Covers what specs and tickets use:
// headings, paragraphs, bullet/numbered/task lists (one level), fenced code, inline code, bold, italics, links.
export function mdToHtml(md) {
  const lines = String(md ?? '').replace(/\r\n?/g, '\n').split('\n');
  const html = [];
  let para = [];
  let list = null; // 'ul' | 'ol'
  const flushPara = () => { if (para.length) html.push(`<p>${inline(para.join(' '))}</p>`); para = []; };
  const closeList = () => { if (list) html.push(`</${list}>`); list = null; };
  const openList = (kind) => { if (list !== kind) { closeList(); html.push(`<${kind}>`); list = kind; } };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m;
    if ((m = line.match(/^\s*```/))) {
      flushPara(); closeList();
      const code = [];
      while (++i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i]);
      html.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`);
    } else if ((m = line.match(/^(#{1,6})\s+(.*)$/))) {
      flushPara(); closeList();
      html.push(`<h${m[1].length}>${inline(m[2].trim())}</h${m[1].length}>`);
    } else if ((m = line.match(/^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/))) {
      flushPara(); openList('ul');
      html.push(`<li>${m[1] === ' ' ? '☐' : '☑'} ${inline(m[2])}</li>`);
    } else if ((m = line.match(/^\s*[-*+]\s+(.*)$/))) {
      flushPara(); openList('ul');
      html.push(`<li>${inline(m[1])}</li>`);
    } else if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) {
      flushPara(); openList('ol');
      html.push(`<li>${inline(m[1])}</li>`);
    } else if (!line.trim()) {
      flushPara(); closeList();
    } else if (list && /^\s{2,}\S/.test(line)) {
      html[html.length - 1] = html[html.length - 1].replace(/<\/li>$/, ` ${inline(line.trim())}</li>`);
    } else {
      closeList();
      para.push(line.trim());
    }
  }
  flushPara(); closeList();
  return html.join('\n');
}

// Azure Boards HTML -> readable plain text (Markdown-ish).
export function htmlToText(html) {
  if (!html) return '';
  return String(html)
    .replace(/<\s*h(\d)[^>]*>/gi, (_, n) => `\n${'#'.repeat(Number(n))} `)
    .replace(/<\s*(br|\/p|\/div|\/li|\/h\d|\/pre|\/tr)\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// ---------- tags ----------

export const splitTags = (s) => String(s ?? '').split(/[;,]/).map((t) => t.trim()).filter(Boolean);

export function mergeTags(current, add = [], remove = []) {
  const drop = new Set(remove.flatMap(splitTags).map((t) => t.toLowerCase()));
  const out = [];
  for (const t of [...splitTags(current), ...add.flatMap(splitTags)]) {
    if (drop.has(t.toLowerCase()) || out.some((o) => o.toLowerCase() === t.toLowerCase())) continue;
    out.push(t);
  }
  return out.join('; ');
}

// ---------- work items ----------

export const relId = (rel) => Number(String(rel.url).split('/').pop());

export function relationOp(org, linkName, targetId) {
  const rel = LINKS[linkName];
  if (!rel) throw new Error(`unknown link "${linkName}"; use one of: ${Object.keys(LINKS).join(', ')}`);
  const id = Number(targetId);
  if (!Number.isInteger(id) || id <= 0) throw new Error(`--${linkName} expects a work item id, got "${targetId}"`);
  return { op: 'add', path: '/relations/-', value: { rel, url: `${org.replace(/\/$/, '')}/_apis/wit/workItems/${id}` } };
}

export const fieldOp = (name, value) => ({ op: 'add', path: `/fields/${fieldName(name)}`, value });

// Compact view of a REST work item.
export function summarize(item, org, project) {
  const f = item.fields ?? {};
  const out = {
    id: item.id,
    type: f['System.WorkItemType'],
    title: f['System.Title'],
    state: f['System.State'],
    assigned: f['System.AssignedTo']?.uniqueName ?? f['System.AssignedTo']?.displayName ?? null,
    tags: splitTags(f['System.Tags']),
    area: f['System.AreaPath'],
    iteration: f['System.IterationPath'],
    parent: f['System.Parent'] ?? null,
  };
  if (org && project) out.url = `${org.replace(/\/$/, '')}/${encodeURIComponent(project)}/_workitems/edit/${item.id}`;
  if (item.relations) {
    out.links = {};
    for (const r of item.relations) {
      const name = LINK_NAMES[r.rel];
      if (name) (out.links[name] ??= []).push(relId(r));
    }
  }
  return out;
}

export const isDone = (state, doneStates = DONE_STATES) => doneStates.includes(state);

// Children of a parent that can start now: not done, unassigned, every predecessor done.
// children: REST items with relations; stateOf: Map id -> state for every predecessor.
export function frontier(children, stateOf, doneStates = DONE_STATES) {
  return children
    .filter((c) => !isDone(c.fields['System.State'], doneStates))
    .map((c) => {
      const blockers = (c.relations ?? []).filter((r) => r.rel === LINKS['blocked-by']).map(relId);
      const open = blockers.filter((b) => !isDone(stateOf.get(b), doneStates));
      return { item: c, open };
    })
    .map(({ item, open }) => ({
      id: item.id,
      title: item.fields['System.Title'],
      state: item.fields['System.State'],
      assigned: item.fields['System.AssignedTo']?.uniqueName ?? null,
      openBlockers: open,
      ready: open.length === 0 && !item.fields['System.AssignedTo'],
    }))
    .sort((a, b) => a.id - b.id);
}

// ---------- pull requests ----------

const VOTE_NAMES = { 10: 'approved', 5: 'approved with suggestions', 0: 'no vote', '-5': 'waiting for author', '-10': 'rejected' };
const shortRef = (ref) => String(ref ?? '').replace(/^refs\/heads\//, '');

export function summarizePr(p, t) {
  const out = {
    id: p.pullRequestId,
    title: p.title,
    status: p.status,
    draft: Boolean(p.isDraft),
    source: shortRef(p.sourceRefName),
    target: shortRef(p.targetRefName),
    author: p.createdBy?.uniqueName ?? p.createdBy?.displayName,
    created: p.creationDate,
    mergeStatus: p.mergeStatus,
    head: p.lastMergeSourceCommit?.commitId,
    reviewers: (p.reviewers ?? []).map((r) => ({
      name: r.isContainer ? r.displayName : (r.uniqueName ?? r.displayName), vote: r.vote, verdict: VOTE_NAMES[r.vote] ?? String(r.vote), required: Boolean(r.isRequired),
    })),
  };
  if (t?.org && t.project && t.repository) {
    out.url = `${t.org}/${encodeURIComponent(t.project)}/_git/${encodeURIComponent(t.repository)}/pullrequest/${p.pullRequestId}`;
  }
  return out;
}

// A review thread without system noise; null for threads that hold only system comments.
export function summarizeThread(th) {
  const comments = (th.comments ?? []).filter((c) => c.commentType !== 'system' && !c.isDeleted).map((c) => ({
    id: c.id, by: c.author?.displayName, date: c.publishedDate, text: c.content,
  }));
  if (!comments.length) return null;
  const ctx = th.threadContext;
  return {
    id: th.id,
    status: th.status ?? 'unknown',
    file: ctx?.filePath ?? null,
    line: ctx?.rightFileStart?.line ?? ctx?.leftFileStart?.line ?? null,
    comments,
  };
}
