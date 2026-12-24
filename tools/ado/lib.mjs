// Pure helpers for ado.mjs and the guard hook: no network, no file system. Tested by tests/ado.test.mjs.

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
  'acceptance', 'acceptance-file', 'repro', 'repro-file', 'text', 'file', 'format', 'parent', 'blocked-by', 'blocks', 'related', 'child',
  'area', 'iteration', 'state', 'assign', 'tags', 'add-tag', 'remove-tag', 'field', 'wiql', 'wiql-file', 'top',
  'out', 'reason', 'source', 'target', 'reviewer', 'work-item', 'status', 'search', 'merge']);
const SWITCHES = new Set(['help', 'dry-run', 'md', 'mine', 'all', 'draft', 'publish', 'keep-branch']);
const REPEATABLE = new Set(['field', 'add-tag', 'remove-tag', 'blocked-by', 'blocks', 'related', 'child', 'reviewer',
  'work-item']);

// Commands that only read. Everything else is a write: the guard hook asks before it runs.
const READS = new Set(['check', 'me', 'show', 'comments', 'mine', 'query']);
const PR_READS = new Set(['list', 'show', 'checks', 'threads']);
export const isRead = ([command, sub]) => (command === 'pr' ? sub === undefined || PR_READS.has(sub) : READS.has(command));

export function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (/^-[a-z]/i.test(a)) throw new Error(`unknown option ${a}; options start with --`);
    if (!a.startsWith('--') || a === '--') { args._.push(a); continue; }
    let key = a.slice(2);
    let value;
    const eq = key.indexOf('=');
    if (eq > 0) { value = key.slice(eq + 1); key = key.slice(0, eq); }
    if (VALUE_FLAGS.has(key)) {
      if (value === undefined) {
        // "--title --dry-run" is a missing title, not a title.
        const next = argv[i + 1];
        if (next === undefined || /^--[a-z][\w-]*$/i.test(next)) {
          throw new Error(`--${key} needs a value; write --${key}=... if the value starts with --`);
        }
        value = argv[++i];
      }
      if (REPEATABLE.has(key)) (args[key] ??= []).push(value);
      else args[key] = value;
    } else {
      // A mistyped --dry-run must not turn into a real write.
      if (!SWITCHES.has(key)) throw new Error(`unknown option --${key}; see --help`);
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
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, '<img src="$2" alt="$1">')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*\s](?:[^*]*[^*\s])?)\*(?=[\s).,;:!?]|$)/g, '$1<em>$2</em>');
  return out.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[i]}</code>`);
}

// Markdown -> the HTML Azure Boards rich-text fields store. Covers what specs and tickets use:
// headings, paragraphs, bullet/numbered/task lists (one level), tables, fenced code, inline code, bold, italics,
// links, images. htmlToText reads the same things back, so a text can be fetched, changed and stored again.
// A pipe inside a cell is written as \| or stands in `code`.
export function cells(line) {
  const out = [''];
  for (const [part] of line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').matchAll(/`[^`]*`|\\\||\||[^`\\|]+|[`\\]/g)) {
    if (part === '|') out.push(''); else out[out.length - 1] += part.replaceAll('\\|', '|');
  }
  return out.map((c) => c.trim());
}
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
    } else if (/^\s*\|/.test(line) && /^\s*\|[\s|:-]*-[\s|:-]*$/.test(lines[i + 1] ?? '')) {
      flushPara(); closeList();
      const row = (tag, text) => `<tr>${cells(text).map((c) => `<${tag}>${inline(c)}</${tag}>`).join('')}</tr>`;
      const rows = [row('th', line)];
      for (i++; /^\s*\|/.test(lines[i + 1] ?? ''); i++) rows.push(row('td', lines[i + 1]));
      html.push(`<table>${rows.join('')}</table>`);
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
    } else if (list) { // as in Markdown, a line right below an item belongs to it
      html[html.length - 1] = html[html.length - 1].replace(/<\/li>$/, ` ${inline(line.trim())}</li>`);
    } else {
      closeList();
      para.push(line.trim());
    }
  }
  flushPara(); closeList();
  return html.join('\n');
}

// The board's own editor and text pasted from Word write umlauts, dashes and quotes as entities.
const ENTITIES = { nbsp: ' ', lt: '<', gt: '>', quot: '"', apos: "'", auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß',
  eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç', ndash: '–', mdash: '—', hellip: '…', rarr: '→', larr: '←', bdquo: '„', ldquo: '“', rdquo: '”',
  lsquo: '‘', rsquo: '’', laquo: '«', raquo: '»', euro: '€', pound: '£', sect: '§', deg: '°', middot: '·', bull: '•', times: '×', le: '≤', ge: '≥', ne: '≠', amp: '&' };
const decode = (s) => s.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(\w+));/gi, (all, dec, hex, name) => {
  const code = dec ? Number(dec) : hex ? parseInt(hex, 16) : 0;
  if (code) return code === 160 ? ' ' : code <= 0x10ffff ? String.fromCodePoint(code) : all;
  return ENTITIES[name] ?? all;
});

// Azure Boards HTML -> Markdown.
export function htmlToText(html) {
  if (!html) return '';
  const attribute = (tag, name) => tag.match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)`, 'i'))?.[1] ?? '';
  const code = []; // set aside, so that nothing below changes it
  const keep = (text) => `\u0000${code.push(text) - 1}\u0000`;
  // Lists from the inside out. A line break in an item becomes an indented line, and a list in an item an indented list.
  const list = (all, kind, body, at, whole) => {
    const before = whole.slice(0, at);
    const inItem = (before.match(/<li[\s>]/gi) ?? []).length > (before.match(/<\/li>/gi) ?? []).length;
    const items = body.split(/<li[^>]*>/i).slice(1).map((text, i) => {
      const lines = text.replace(/<\/li>[\s\S]*$/i, '').replace(/<(p|div)(\s[^>]*)?>/gi, '').replace(/<(br|\/p|\/div)\s*\/?>/gi, '\n')
        .split('\n').map((l) => l.trimEnd()).filter((l) => l.trim());
      const rest = lines.slice(1).map((l) => (/^ {2}/.test(l) ? l : `  ${l.trim()}`));
      const mark = kind.toLowerCase() === 'ol' ? `${i + 1}. ` : '- ';
      return [mark + (lines[0] ?? '').trim().replace(/^☐ ?/, '[ ] ').replace(/^☑ ?/, '[x] '), ...rest].join('\n');
    });
    return inItem ? `\n${items.join('\n').split('\n').map((l) => `  ${l}`).join('\n')}\n` : `\n\n${items.join('\n')}\n\n`;
  };
  const lists = (s) => {
    for (let last; last !== s;) { last = s; s = s.replace(/<([uo]l)(?:\s[^>]*)?>((?:(?!<[uo]l[\s>])[\s\S])*?)<\/\1>/i, list); }
    return s;
  };
  return lists(String(html).replace(/&nbsp;|&#160;|&#xa0;|\u00a0/gi, ' ')
    .replace(/<pre[^>]*>(?:\s*<code[^>]*>)?([\s\S]*?)(?:<\/code>\s*)?<\/pre>/gi, (_, c) => `\n${keep(`\`\`\`\n${c.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')}\n\`\`\``)}\n`)
    .replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (_, c) => keep(`\`${c.replace(/<[^>]+>/g, '')}\``))
    .replace(/<img\b[^>]*>/gi, (tag) => `![${attribute(tag, 'alt')}](${attribute(tag, 'src')})`)
    .replace(/(<a\b[^>]*>)([\s\S]*?)<\/a>/gi, (_, tag, text) => {
      const href = attribute(tag, 'href');
      return href && href !== text ? `[${text}](${href})` : text;
    })
    .replace(/<(strong|b)(?:\s[^>]*)?>(\s*)([\s\S]*?)(\s*)<\/\1>/gi, (_, t, a, text, b) => (text ? `${a}**${text}**${b}` : a + b))
    .replace(/<(em|i)(?:\s[^>]*)?>(\s*)([\s\S]*?)(\s*)<\/\1>/gi, (_, t, a, text, b) => (text ? `${a}*${text}*${b}` : a + b))
    .replace(/<table[^>]*>([\s\S]*?)<\/table>/gi, (_, body) => {
      const rows = [...body.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((r) => [...r[1].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)]
        .map((c) => c[1].replace(/<(br|\/p|\/div|\/?li|\/?[uo]l)(\s[^>]*)?\/?>/gi, ' ').replace(/\s+/g, ' ').trim().replaceAll('|', '\\|')));
      const lines = rows.map((r) => `| ${r.join(' | ')} |`);
      if (rows.length) lines.splice(1, 0, `|${'---|'.repeat(rows[0].length)}`);
      return `\n${lines.join('\n')}\n\n`;
    })
  )
    .replace(/<\s*h(\d)[^>]*>/gi, (_, n) => `\n${'#'.repeat(Number(n))} `)
    .replace(/<\s*(br|\/p|\/div|\/li|\/h\d|\/pre|\/tr)\s*\/?>/gi, '\n').replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/[ \t]+\n/g, '\n').replace(/^(\s*(?:- |\d+\. ).*)\n\n(?=(?:- |\d+\. ))/gm, '$1\n').replace(/\n{3,}/g, '\n\n').trim()
    .replace(/\u0000(\d+)\u0000/g, (_, n) => code[n])
    .replace(/&[#\w]+;/g, decode);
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
    createdBy: f['System.CreatedBy']?.uniqueName ?? f['System.CreatedBy']?.displayName ?? null,
    created: f['System.CreatedDate'] ?? null,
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
