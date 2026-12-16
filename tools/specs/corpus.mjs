// Pure logic for the committed spec corpus in .engineering/: parsing, indexing, search, traceability
// graph, stage-scoped context and lint. No file system, no network. Tested by tests/specs.test.mjs.

export const KINDS = ['capability', 'change', 'adr'];
export const STATUS = {
  capability: ['active', 'retired'],
  change: ['draft', 'approved', 'shipped', 'superseded', 'abandoned'],
  adr: ['accepted', 'superseded', 'deprecated'],
};
export const RISKS = ['low', 'medium', 'high'];
export const CONTEXT_STAGES = ['intake', 'spec', 'build', 'verify', 'pr', 'review'];

// Required front-matter keys per kind. Status-specific rules (owner/last_verified for active
// capabilities, tests/symbols for shipped changes) are checked separately in lintCorpus.
export const REQUIRED_FIELDS = {
  capability: ['kind', 'status', 'id', 'title', 'area'],
  change: ['kind', 'status', 'id', 'title', 'work_item', 'area', 'risk'],
  adr: ['kind', 'status', 'id', 'title', 'area', 'date'],
};

// Search field boosts: durable ids and symbols outrank prose.
export const FIELD_BOOST = { title: 3, requirement: 5, symbol: 4, test: 2, tag: 2, area: 2, body: 1 };

// ---------- paths and links ----------

export const toPosix = (p) => String(p ?? '').replace(/\\/g, '/');

export function normalizeRel(p) {
  const out = [];
  for (const seg of toPosix(p).split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (out.length && out[out.length - 1] !== '..') out.pop();
      else out.push('..');
    } else out.push(seg);
  }
  return out.join('/');
}

export const posixDirname = (p) => {
  const s = normalizeRel(p);
  const i = s.lastIndexOf('/');
  return i < 0 ? '.' : s.slice(0, i) || '.';
};

export const posixJoin = (...parts) => normalizeRel(parts.filter((p) => p !== undefined && p !== null && p !== '').join('/'));

export const isExternalLink = (link) => /^[a-z][a-z0-9+.-]*:\/\//i.test(String(link ?? '').trim());

// Candidate repository-relative paths for a relative Markdown link. Links are tried relative to
// the document, relative to the repository root, and relative to .engineering/.
export function linkCandidates(docPath, link) {
  const raw0 = String(link ?? '').trim();
  if (!raw0 || isExternalLink(raw0)) return [];
  const raw = toPosix(raw0.replace(/^<|>$/g, '').split('#')[0].split('?')[0].trim());
  if (!raw) return [];
  const out = [];
  const push = (p) => {
    const n = normalizeRel(p);
    if (n && !n.startsWith('../') && !out.includes(n)) out.push(n);
  };
  if (raw.startsWith('/')) push(raw.slice(1));
  else {
    push(posixJoin(posixDirname(docPath), raw));
    push(raw);
    if (!raw.startsWith('.engineering/')) push(posixJoin('.engineering', raw));
  }
  return out;
}

// The first candidate that exists, using the caller's exists() predicate.
export function resolveLink(docPath, link, exists) {
  for (const candidate of linkCandidates(docPath, link)) {
    if (exists(candidate)) return candidate;
  }
  return null;
}

// ---------- front matter ----------

function splitList(inner) {
  const out = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (quote) {
      cur += c;
      if (c === quote && inner[i - 1] !== '\\') quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
      cur += c;
    } else if (c === ',') {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  out.push(cur);
  return out.map((s) => parseScalar(s)).filter((v) => v !== '');
}

export function parseScalar(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (s.startsWith('[') && s.endsWith(']')) return splitList(s.slice(1, -1));
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    return s.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) return s.slice(1, -1).replace(/''/g, "'");
  if (/^(true|false)$/i.test(s)) return s.toLowerCase() === 'true';
  // Keep leading-zero identifiers (ADR numbers, ids) as strings.
  if (/^-?0\d+$/.test(s)) return s;
  if (/^-?\d+$/.test(s)) return Number(s);
  if (/^-?\d+\.\d+$/.test(s)) return Number(s);
  return s;
}

// Small, dependency-free YAML-ish front matter: key: value, key: [a, b], quoted strings,
// booleans and numbers. Multiline values are not supported (and are reported as errors).
export function parseFrontMatter(text) {
  const normalized = String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const empty = { present: false, data: {}, body: normalized, bodyLine: 1, raw: '', lines: {}, errors: [] };
  if (lines[0].trim() !== '---') return empty;
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') { end = i; break; }
  }
  if (end < 0) return { ...empty, present: true, errors: ['unterminated front matter (missing closing ---)'] };
  const data = {};
  const keyLines = {};
  const errors = [];
  for (let i = 1; i < end; i++) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const colon = line.indexOf(':');
    if (colon <= 0) { errors.push(`line ${i + 1}: expected "key: value"`); continue; }
    const key = line.slice(0, colon).trim();
    if (!key) { errors.push(`line ${i + 1}: empty key`); continue; }
    data[key] = parseScalar(line.slice(colon + 1));
    keyLines[key] = i + 1;
  }
  return {
    present: true, data, body: lines.slice(end + 1).join('\n'), bodyLine: end + 2,
    raw: lines.slice(1, end).join('\n'), lines: keyLines, errors,
  };
}

// ---------- documents ----------

const asList = (v) => {
  if (v === undefined || v === null) return [];
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  // Lists should use [a, b], but tolerate a plain comma-separated value as well.
  return String(v).split(',').map((x) => x.trim()).filter(Boolean);
};
const asText = (v) => (v === undefined || v === null ? '' : String(v).trim());
const lowerList = (v) => asList(v).map((x) => x.toLowerCase());

export function kindFromPath(path) {
  const p = toPosix(path).toLowerCase();
  if (p.includes('/adr/') || p.startsWith('adr/')) return 'adr';
  if (p.includes('/specs/capabilities/') || p.startsWith('specs/capabilities/')) return 'capability';
  if (p.includes('/specs/changes/') || p.startsWith('specs/changes/')) return 'change';
  if (/(^|\/)glossary\.md$/.test(p)) return 'glossary';
  return '';
}

export function extractSections(body, bodyLine = 1) {
  const lines = String(body ?? '').split('\n');
  const heads = [];
  lines.forEach((line, i) => {
    const m = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (m) heads.push({ level: m[1].length, heading: m[2].trim(), index: i, line: bodyLine + i });
  });
  return heads.map((h, idx) => {
    let end = lines.length;
    for (let j = idx + 1; j < heads.length; j++) {
      if (heads[j].level <= h.level) { end = heads[j].index; break; }
    }
    return { heading: h.heading, level: h.level, line: h.line, endLine: bodyLine + end - 1, text: lines.slice(h.index + 1, end).join('\n').trim() };
  });
}

export function findSection(doc, name) {
  const want = String(name).toLowerCase();
  const sections = doc.sections ?? [];
  return sections.find((s) => s.heading.toLowerCase() === want)
    ?? sections.find((s) => s.heading.toLowerCase().startsWith(want))
    ?? null;
}

const REQUIREMENT_RE = /\bREQ-[A-Z0-9]+-\d+\b/g;
export const requirementIds = (text) => [...new Set(String(text ?? '').match(REQUIREMENT_RE) ?? [])];

// Parse one corpus document. Never throws: malformed front matter is reported in the doc so lint
// can explain it, and search/context can still use what is readable.
export function parseDoc(path, text) {
  const rel = toPosix(path);
  const fm = parseFrontMatter(text);
  const fmData = fm.data ?? {};
  const kind = String(fmData.kind ?? kindFromPath(rel) ?? '').toLowerCase();
  const sections = extractSections(fm.body, fm.bodyLine);
  const sectionMap = {};
  for (const s of sections) if (!sectionMap[s.heading.toLowerCase()]) sectionMap[s.heading.toLowerCase()] = s;
  const title = asText(fmData.title) || sections.find((s) => s.level === 1)?.heading || rel.split('/').pop().replace(/\.md$/i, '');
  const requirements = asList(fmData.requirements);
  const newRequirements = asList(fmData.new_requirements ?? fmData.newRequirements);
  const bodyRequirements = requirementIds(fm.body);
  const basename = rel.split('/').pop().replace(/\.md$/i, '');
  const filenameId = kind === 'change' ? (basename.match(/^(\d+)-/)?.[1] ?? '') : kind === 'adr' ? (basename.match(/^(\d{4})-/)?.[1] ?? '') : basename;
  const acceptance = findSection({ sections }, 'acceptance criteria');
  const openQuestions = findSection({ sections }, 'open questions');
  const todoLines = fm.body.split('\n')
    .map((line, i) => ({ line: fm.bodyLine + i, text: line.trim() }))
    .filter(({ text: t }) => /\b(TODO|TBD|open question)\b/i.test(t));
  const id = fmData.id;
  const workItem = fmData.work_item;
  return {
    path: rel,
    kind,
    id,
    idKey: id === undefined || id === null ? '' : String(id),
    filenameId,
    title,
    status: asText(fmData.status).toLowerCase(),
    area: asList(fmData.area),
    owner: asText(fmData.owner),
    risk: asText(fmData.risk).toLowerCase(),
    requirements,
    newRequirements,
    // A capability defines its requirements; a change declares only new_requirements (its
    // requirements field lists ids that already exist and are merely implemented).
    definedRequirements: kind === 'capability' ? requirements : kind === 'change' ? newRequirements : [],
    requirementRefs: [...new Set([...requirements, ...newRequirements, ...bodyRequirements])],
    bodyRequirements,
    decisions: asList(fmData.decisions),
    symbols: asList(fmData.symbols),
    tests: asList(fmData.tests),
    supersedes: asList(fmData.supersedes),
    supersededBy: asList(fmData.superseded_by ?? fmData.supersededBy),
    tags: lowerList(fmData.tags),
    workItem,
    workItemKey: workItem === undefined || workItem === null ? '' : String(workItem),
    pr: fmData.pr === undefined || fmData.pr === null ? null : fmData.pr,
    verifiedAt: asText(fmData.verified_at ?? fmData.verifiedAt) || null,
    lastVerified: asText(fmData.last_verified ?? fmData.lastVerified) || null,
    date: asText(fmData.date) || null,
    frontMatter: fmData,
    frontMatterLines: fm.lines,
    frontMatterPresent: fm.present,
    frontMatterErrors: fm.errors,
    frontMatterRaw: fm.raw,
    body: fm.body,
    bodyLine: fm.bodyLine,
    text: String(text ?? '').replace(/\r\n?/g, '\n'),
    sections,
    sectionMap,
    acceptance: acceptance?.text ?? '',
    acceptanceItems: (acceptance?.text ?? '').split('\n').map((l) => l.trim()).filter((l) => /^[-*+]\s+/.test(l)),
    openQuestions: (openQuestions?.text ?? '').split('\n').map((l) => l.trim()).filter(Boolean).length
      ? openQuestions.text.split('\n').map((l) => l.trim()).filter(Boolean)
      : todoLines.map((l) => l.text),
    openQuestionLines: openQuestions
      ? openQuestions.text.split('\n').map((l, i) => ({ line: openQuestions.line + 1 + i, text: l.trim() })).filter((l) => l.text)
      : todoLines,
  };
}

// ---------- tokenizing, index, BM25 ----------

const IDENT = /[A-Za-z0-9]+(?:[-_./][A-Za-z0-9]+)*/g;

// Emit whole identifiers (REQ-PAY-001, parseJournal) plus their parts, so an exact id and a
// single word both match.
export function tokenize(text) {
  const out = [];
  for (const m of String(text ?? '').matchAll(IDENT)) {
    const id = m[0].toLowerCase();
    out.push(id);
    const parts = m[0].replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[-_./\s]+/).filter(Boolean);
    for (const p of parts) {
      const t = p.toLowerCase();
      if (t !== id) out.push(t);
    }
  }
  return out;
}

export function countTokens(text) {
  const counts = new Map();
  for (const t of tokenize(text)) counts.set(t, (counts.get(t) ?? 0) + 1);
  return counts;
}

export function docFields(doc) {
  return {
    title: [doc.title, doc.idKey, doc.filenameId].filter(Boolean).join(' '),
    requirement: [...new Set([...doc.definedRequirements, ...doc.requirementRefs])].join(' '),
    symbol: doc.symbols.join(' '),
    test: doc.tests.join(' '),
    tag: doc.tags.join(' '),
    area: doc.area.join(' '),
    body: doc.body,
  };
}

const sortedObject = (entries, compare = (a, b) => a[0].localeCompare(b[0])) =>
  Object.fromEntries([...entries].sort(compare));

// Inverted index with field boosts and BM25-ready document lengths. Deterministic ordering.
export function buildIndex(docs) {
  const sorted = [...docs].sort((a, b) => a.path.localeCompare(b.path));
  const terms = new Map();
  const docInfo = {};
  let totalLength = 0;
  for (const doc of sorted) {
    const fields = docFields(doc);
    const tf = {};
    let length = 0;
    for (const [field, text] of Object.entries(fields)) {
      const boost = FIELD_BOOST[field] ?? 1;
      for (const [token, count] of countTokens(text)) {
        const weight = count * boost;
        tf[token] = (tf[token] ?? 0) + weight;
        length += weight;
      }
    }
    docInfo[doc.path] = { length };
    totalLength += length;
    for (const [token, weight] of Object.entries(tf)) {
      if (!terms.has(token)) terms.set(token, {});
      terms.get(token)[doc.path] = weight;
    }
  }
  const termEntries = [...terms.entries()].map(([token, postings]) => [token, sortedObject(Object.entries(postings))]);
  return {
    version: 1,
    docCount: sorted.length,
    avgLength: sorted.length ? Number((totalLength / sorted.length).toFixed(4)) : 0,
    docs: sortedObject(Object.entries(docInfo)),
    terms: sortedObject(termEntries),
  };
}

const round = (n, digits = 4) => Number(Number(n).toFixed(digits));
const splitFilter = (value) => (value === undefined || value === null || value === ''
  ? [] : String(value).split(/[,\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean));

export function areaOverlap(a, b) {
  const aa = asList(a).map((x) => x.toLowerCase());
  const bb = asList(b).map((x) => x.toLowerCase());
  return aa.some((x) => bb.some((y) => x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`)));
}

function areaProximity(areas, area) {
  if (!area) return 1;
  const want = String(area).toLowerCase();
  let best = 1;
  for (const a of asList(areas).map((x) => x.toLowerCase())) {
    if (a === want) best = Math.max(best, 1.25);
    else if (a.startsWith(`${want}/`) || want.startsWith(`${a}/`)) best = Math.max(best, 1.1);
  }
  return best;
}

const STATUS_WEIGHT = {
  capability: { active: 1.2, retired: 0.5 },
  change: { shipped: 1.1, approved: 1, draft: 0.95, superseded: 0.4, abandoned: 0.3 },
  adr: { accepted: 1.05, superseded: 0.45, deprecated: 0.4 },
};
const statusWeight = (doc) => STATUS_WEIGHT[doc.kind]?.[doc.status] ?? 1;

function dateOf(doc) {
  for (const key of ['lastVerified', 'date', 'verifiedAt']) {
    const t = Date.parse(doc[key] ?? '');
    if (!Number.isNaN(t)) return t;
  }
  return null;
}

function referenceDate(docs) {
  let max = null;
  for (const doc of docs) {
    const t = dateOf(doc);
    if (t !== null && (max === null || t > max)) max = t;
  }
  return max;
}

function provenanceFor(doc, tokens) {
  const matches = [];
  const fmLine = (key) => doc.frontMatterLines?.[key] ?? 1;
  const lower = (s) => String(s ?? '').toLowerCase();
  for (const token of tokens) {
    if (lower(doc.title).includes(token)) {
      matches.push({ term: token, field: 'title', heading: 'title', line: fmLine('title') });
      continue;
    }
    if (doc.requirementRefs.some((r) => lower(r).includes(token)) || lower(doc.requirementRefs.join(' ')).includes(token)) {
      matches.push({ term: token, field: 'requirements', heading: 'requirements', line: fmLine('requirements') });
      continue;
    }
    if (doc.symbols.some((s) => lower(s).includes(token))) {
      matches.push({ term: token, field: 'symbols', heading: 'symbols', line: fmLine('symbols') });
      continue;
    }
    if (doc.tests.some((s) => lower(s).includes(token))) {
      matches.push({ term: token, field: 'tests', heading: 'tests', line: fmLine('tests') });
      continue;
    }
    let found = null;
    for (const section of doc.sections) {
      const lines = section.text.split('\n');
      const idx = lines.findIndex((l) => tokenize(l).includes(token));
      if (idx >= 0) { found = { field: 'body', heading: section.heading, line: section.line + 1 + idx }; break; }
    }
    if (!found && tokenize(doc.body).includes(token)) found = { field: 'body', heading: 'body', line: doc.bodyLine };
    if (found) matches.push({ term: token, ...found });
  }
  return matches;
}

// Rank documents. Structured filters (kind/status/area) run first, then BM25, then status,
// recency and area-proximity weights. Recency is relative to the newest dated document in the
// corpus so results are deterministic.
export function searchDocs(corpus, options = {}) {
  const docs = corpus.docs ?? [];
  const index = corpus.index ?? buildIndex(docs);
  const query = String(options.query ?? '').trim();
  const kinds = splitFilter(options.kind);
  const statuses = splitFilter(options.status);
  const area = options.area ? String(options.area).trim().toLowerCase() : '';
  const limit = options.limit === undefined ? 10 : Number(options.limit);
  if (!Number.isInteger(limit) || limit <= 0) throw new Error('limit must be a positive integer');
  const tokens = [...new Set(tokenize(query))];
  const ref = referenceDate(docs);

  const candidates = docs.filter((doc) => {
    if (kinds.length && !kinds.includes(doc.kind)) return false;
    if (statuses.length && !statuses.includes(doc.status)) return false;
    if (area && !areaOverlap(doc.area, area)) return false;
    return true;
  });

  const k1 = 1.2;
  const b = 0.75;
  const N = index.docCount || docs.length;
  const avg = index.avgLength || 1;
  const scored = [];
  for (const doc of candidates) {
    const dl = index.docs?.[doc.path]?.length ?? 0;
    let base = 0;
    for (const token of tokens) {
      const postings = index.terms?.[token];
      if (!postings) continue;
      const tf = postings[doc.path] ?? 0;
      if (!tf) continue;
      const df = Object.keys(postings).length;
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      base += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * dl) / avg)));
    }
    if (tokens.length && base <= 0) continue;
    const sw = statusWeight(doc);
    const prox = areaProximity(doc.area, area);
    let recency = 1;
    const t = dateOf(doc);
    if (ref !== null && t !== null) recency = 1 + 0.05 * Math.max(0, 1 - Math.max(0, ref - t) / (730 * 86400e3));
    const score = (tokens.length ? base : 1) * sw * prox * recency;
    const provenance = provenanceFor(doc, tokens);
    const first = provenance[0] ?? { heading: 'front matter', line: 1 };
    const includedBecause = [];
    if (kinds.length) includedBecause.push(`kind=${doc.kind}`);
    if (statuses.length) includedBecause.push(`status=${doc.status}`);
    if (area) includedBecause.push(`area~${area}`);
    for (const m of provenance.slice(0, 3)) includedBecause.push(`matched "${m.term}" in ${m.field}`);
    if (sw !== 1) includedBecause.push(`status weight ${sw}`);
    if (prox !== 1) includedBecause.push(`area proximity ${prox}`);
    scored.push({
      path: doc.path, kind: doc.kind, id: doc.id ?? null, title: doc.title, status: doc.status,
      area: doc.area, score: round(score), bm25: round(base),
      heading: first.heading, line: first.line,
      provenance, includedBecause,
    });
  }
  scored.sort((x, y) => y.score - x.score || y.bm25 - x.bm25 || x.path.localeCompare(y.path));
  return scored.slice(0, limit);
}

// ---------- traceability graph ----------

function graphNodeType(id, docPaths) {
  if (docPaths.has(id) || /\.md$/i.test(id)) return 'doc';
  if (/^REQ-[A-Z0-9]+-\d+$/i.test(id)) return 'requirement';
  if (/[\\/]/.test(id) || /\.(test|spec)\.[a-z0-9]+$/i.test(id)) return 'test';
  return 'symbol';
}

// Edges: change implements/declares requirement, capability defines requirement, decisions point
// at ADRs, supersession, and docs reference tests and symbols.
export function buildGraph(docs, { resolve = (docPath, link) => linkCandidates(docPath, link)[0] ?? null } = {}) {
  const byPath = new Map(docs.map((d) => [d.path, d]));
  const edges = [];
  const add = (from, to, type) => {
    if (!from || !to) return;
    edges.push({ from, to, type });
  };
  for (const doc of [...docs].sort((a, b) => a.path.localeCompare(b.path))) {
    if (doc.kind === 'capability') for (const req of doc.requirements) add(doc.path, req, 'defines');
    if (doc.kind === 'change') {
      for (const req of doc.requirements) add(doc.path, req, 'implements');
      for (const req of doc.newRequirements) add(doc.path, req, 'declares');
      // A change touches a capability when it implements one of its requirements or shares its area.
      for (const cap of docs.filter((d) => d.kind === 'capability').sort((a, b) => a.path.localeCompare(b.path))) {
        const reqs = new Set(cap.requirements);
        if (doc.requirementRefs.some((r) => reqs.has(r)) || areaOverlap(cap.area, doc.area)) add(doc.path, cap.path, 'touches');
      }
    }
    for (const link of doc.decisions) {
      const target = resolve(doc.path, link);
      if (target) add(doc.path, target, 'decided-by');
    }
    for (const link of doc.supersedes) {
      const target = resolve(doc.path, link);
      if (target) add(doc.path, target, 'supersedes');
    }
    for (const link of doc.supersededBy) {
      const target = resolve(doc.path, link);
      if (target) add(doc.path, target, 'superseded-by');
    }
    for (const symbol of doc.symbols) add(doc.path, symbol, 'uses-symbol');
    for (const test of doc.tests) add(doc.path, normalizeRel(test), 'tested-by');
  }
  const unique = new Map(edges.map((e) => [`${e.from}\u0000${e.type}\u0000${e.to}`, e]));
  const sorted = [...unique.values()].sort((a, b) => a.from.localeCompare(b.from) || a.type.localeCompare(b.type) || a.to.localeCompare(b.to));
  const nodeIds = new Set([...docs.map((d) => d.path), ...sorted.flatMap((e) => [e.from, e.to])]);
  const nodes = [...nodeIds].sort().map((id) => ({ id, type: graphNodeType(id, byPath) }));
  return { version: 1, nodes, edges: sorted };
}

// ---------- stage-scoped context ----------

const byteLength = (s) => Buffer.byteLength(String(s ?? ''), 'utf8');

export function truncateUtf8(text, maxBytes) {
  const s = String(text ?? '');
  if (byteLength(s) <= maxBytes) return s;
  let lo = 0;
  let hi = s.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (byteLength(s.slice(0, mid)) <= maxBytes) lo = mid;
    else hi = mid - 1;
  }
  return s.slice(0, lo);
}

function pickCurrentChange(changes, itemId) {
  const id = String(itemId ?? '');
  const matches = changes.filter((d) => d.idKey === id || d.workItemKey === id || d.filenameId === id);
  return matches.sort((a, b) => {
    const rank = { shipped: 4, approved: 3, draft: 2, superseded: 1, abandoned: 0 };
    return (rank[b.status] ?? 0) - (rank[a.status] ?? 0) || b.path.localeCompare(a.path);
  })[0] ?? null;
}

const dateValue = (doc) => dateOf(doc) ?? 0;

function sortByDateDesc(a, b) {
  return dateValue(b) - dateValue(a) || a.path.localeCompare(b.path);
}

function excerpt(doc, heading, content, reason) {
  const section = doc.sections.find((s) => s.heading.toLowerCase() === String(heading).toLowerCase());
  return { path: doc.path, kind: doc.kind, id: doc.id ?? null, title: doc.title, heading, line: section?.line ?? doc.bodyLine, content, reason };
}

function fullDoc(doc, reason) {
  return { path: doc.path, kind: doc.kind, id: doc.id ?? null, title: doc.title, heading: doc.title, line: 1, content: doc.body, reason };
}

// Build a bounded, provenance-rich context pack for one work item and flow stage.
export function buildContext(corpus, options = {}) {
  const stage = String(options.stage ?? '');
  if (!CONTEXT_STAGES.includes(stage)) throw new Error(`unknown context stage "${stage}"; stages: ${CONTEXT_STAGES.join(', ')}`);
  const budget = options.budget === undefined ? 8000 : Number(options.budget);
  if (!Number.isInteger(budget) || budget <= 0) throw new Error('bytes must be a positive integer');
  const itemId = options.itemId;
  const docs = corpus.docs ?? [];
  const pack = { item: Number.isInteger(Number(itemId)) ? Number(itemId) : itemId, stage, area: '', budget, usedBytes: 0, included: [], omitted: [] };
  if (!corpus.exists) {
    return { ...pack, reason: `no .engineering corpus at ${corpus.dir ?? '.engineering'}` };
  }
  if (!docs.length) return { ...pack, reason: 'the corpus is empty' };

  const changes = docs.filter((d) => d.kind === 'change');
  const capabilities = docs.filter((d) => d.kind === 'capability');
  const adrs = docs.filter((d) => d.kind === 'adr');
  const current = pickCurrentChange(changes, itemId);
  const effectiveArea = String(options.area ?? current?.area?.[0] ?? '').trim();
  pack.area = effectiveArea;
  if (current) pack.changeSpec = current.path;

  const activeCaps = capabilities.filter((d) => d.status === 'active').sort((a, b) => a.path.localeCompare(b.path));
  const areaCaps = effectiveArea ? activeCaps.filter((d) => areaOverlap(d.area, effectiveArea)) : activeCaps;
  const caps = areaCaps.length ? areaCaps : activeCaps;

  const byPath = new Map(docs.map((d) => [d.path, d]));
  const refAdrPaths = new Set();
  const refsOf = (doc) => {
    for (const link of doc?.decisions ?? []) {
      const target = resolveLink(doc.path, link, (p) => byPath.has(p));
      if (target) refAdrPaths.add(target);
    }
  };
  caps.forEach(refsOf);
  refsOf(current);
  const areaAdrs = adrs.filter((d) => d.status === 'accepted' && (refAdrPaths.has(d.path) || (effectiveArea && areaOverlap(d.area, effectiveArea))));
  const selectedAdrs = areaAdrs.length ? areaAdrs : (effectiveArea || refAdrPaths.size ? [] : adrs.filter((d) => d.status === 'accepted'));
  const sortedAdrs = [...selectedAdrs].sort(sortByDateDesc);
  const sortedCaps = [...caps].sort((a, b) => a.path.localeCompare(b.path));
  const otherChanges = changes.filter((d) => d !== current).sort(sortByDateDesc);
  const currentReqs = new Set(current?.requirementRefs ?? []);
  const touchedCaps = current
    ? capabilities.filter((d) => d.requirements.some((r) => currentReqs.has(r)) || areaOverlap(d.area, current.area))
    : [];
  const prCaps = touchedCaps.length ? touchedCaps.sort((a, b) => a.path.localeCompare(b.path)) : sortedCaps;

  const items = [];
  if (stage === 'intake') {
    for (const doc of sortedCaps) items.push(fullDoc(doc, effectiveArea ? `capability for area "${effectiveArea}"` : 'active capability (area unknown)'));
    for (const doc of otherChanges.slice(0, 3)) items.push(fullDoc(doc, 'recent change spec'));
    if (current) {
      const content = current.openQuestionLines.map((l) => `- ${l.text}`).join('\n') || current.openQuestions.join('\n');
      if (content.trim()) items.push(excerpt(current, 'Open questions', content, 'open questions in the current change spec'));
      else pack.omitted.push({ path: current.path, reason: 'current change spec has no open questions' });
    }
  } else if (stage === 'spec') {
    for (const doc of sortedCaps) items.push(fullDoc(doc, 'capability requirements and invariants'));
    for (const doc of sortedAdrs) items.push(fullDoc(doc, 'ADR touching the area'));
    const prior = otherChanges.filter((d) => d !== current && (effectiveArea && areaOverlap(d.area, effectiveArea)
      || (current?.tags?.length && d.tags.some((t) => current.tags.includes(t)))));
    for (const doc of prior.slice(0, 5)) {
      const section = doc.sections.find((s) => s.heading.toLowerCase() === 'decisions');
      if (section?.text) items.push(excerpt(doc, 'Decisions', section.text, 'prior decisions in the same area or with the same tags'));
    }
  } else if (stage === 'build') {
    for (const doc of sortedCaps) items.push(fullDoc(doc, 'capability invariants'));
    for (const doc of sortedAdrs) items.push(fullDoc(doc, 'ADR constraint'));
    if (current) items.push(fullDoc(current, 'current change spec'));
    for (const doc of otherChanges) pack.omitted.push({ path: doc.path, reason: 'stage "build" excludes other change specs' });
  } else if (stage === 'verify') {
    for (const doc of sortedCaps) {
      const content = [
        doc.requirements.length ? `Requirements: ${doc.requirements.join(', ')}` : 'Requirements: (none recorded)',
        doc.tests.length ? `Tests:\n${doc.tests.map((t) => `- ${t}`).join('\n')}` : 'Tests: (none recorded)',
      ].join('\n\n');
      items.push(excerpt(doc, 'Requirements and tests', content, 'requirement ids and test map'));
    }
    if (current) {
      const content = [
        current.acceptance.trim() || '(no acceptance criteria recorded)',
        current.requirementRefs.length ? `\nRequirements: ${current.requirementRefs.join(', ')}` : '',
      ].join('').trim();
      items.push(excerpt(current, 'Acceptance criteria', content, 'current change acceptance criteria'));
    }
    for (const doc of otherChanges) pack.omitted.push({ path: doc.path, reason: 'stage "verify" does not include other change specs' });
  } else { // pr, review
    if (current) items.push(fullDoc(current, 'current change spec'));
    if (current) {
      const section = current.sections.find((s) => s.heading.toLowerCase() === 'decisions');
      if (section?.text) items.push(excerpt(current, 'Decisions', section.text, 'decisions recorded in the current change spec'));
    }
    for (const doc of sortedAdrs) items.push(fullDoc(doc, 'ADR touched by the change'));
    for (const doc of prCaps) items.push(fullDoc(doc, 'capability touched by the change'));
  }

  // Deduplicate excerpts of the same document+heading, preserving first-seen order.
  const seen = new Set();
  const ordered = items.filter((item) => {
    const key = `${item.path}\u0000${item.heading}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  let remaining = budget;
  for (const item of ordered) {
    const content = String(item.content ?? '');
    const bytes = byteLength(content);
    if (remaining <= 0) {
      pack.omitted.push({ path: item.path, heading: item.heading, reason: `budget of ${budget} bytes exhausted`, bytes });
      continue;
    }
    const take = Math.min(bytes, remaining);
    const kept = take < bytes ? truncateUtf8(content, take) : content;
    const keptBytes = byteLength(kept);
    pack.included.push({ ...item, content: kept, bytes: keptBytes, truncated: take < bytes });
    pack.usedBytes += keptBytes;
    remaining -= keptBytes;
  }
  if (!pack.included.length && !pack.omitted.length) pack.reason = 'nothing relevant for this stage and item';
  return pack;
}

// ---------- lint ----------

const isPresent = (doc, key) => Object.prototype.hasOwnProperty.call(doc.frontMatter ?? {}, key)
  && doc.frontMatter[key] !== '' && doc.frontMatter[key] !== null && doc.frontMatter[key] !== undefined;
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s ?? '')) && !Number.isNaN(Date.parse(s));

// Pure lint: exists(relPath) resolves links. changedFiles is null (not supplied) or an array of
// repository-relative paths.
export function lintCorpus({ docs = [], changedFiles = null, exists } = {}) {
  const errors = [];
  const warnings = [];
  const err = (file, rule, message) => errors.push({ file, rule, message });
  const warn = (file, rule, message) => warnings.push({ file, rule, message });
  const sortedDocs = [...docs].sort((a, b) => a.path.localeCompare(b.path));
  const byPath = new Map(sortedDocs.map((d) => [d.path, d]));
  // Without an fs callback, resolve links against the documents at hand (useful in unit tests).
  const fileExists = exists ?? ((p) => byPath.has(normalizeRel(p)));
  const changedList = changedFiles === null || changedFiles === undefined
    ? null
    : (Array.isArray(changedFiles) ? changedFiles : String(changedFiles).split(','));
  const changedSet = changedList === null ? null : new Set(changedList.map((p) => normalizeRel(p)).filter(Boolean));

  const idSeen = new Map();
  const reqDefs = new Map();

  for (const doc of sortedDocs) {
    if (doc.kind === 'glossary' || !KINDS.includes(doc.kind)) {
      if (!doc.kind) warn(doc.path, 'kind', 'document has no kind and is not in a known corpus folder');
      continue;
    }
    if (!doc.frontMatterPresent) err(doc.path, 'front-matter', 'missing front matter (expected a --- block)');
    for (const message of doc.frontMatterErrors ?? []) err(doc.path, 'front-matter', message);

    const expectedKind = kindFromPath(doc.path);
    if (expectedKind && expectedKind !== doc.kind) err(doc.path, 'kind', `kind "${doc.kind}" does not match the folder ("${expectedKind}")`);
    if (!STATUS[doc.kind]?.includes(doc.status)) {
      err(doc.path, 'status', `invalid status "${doc.status}" for ${doc.kind}; expected ${STATUS[doc.kind].join('|')}`);
    }
    for (const field of REQUIRED_FIELDS[doc.kind] ?? []) {
      if (!isPresent(doc, field)) err(doc.path, 'required-field', `missing required field "${field}"`);
    }
    if (doc.kind === 'change' && doc.risk && !RISKS.includes(doc.risk)) {
      err(doc.path, 'risk', `invalid risk "${doc.risk}"; expected ${RISKS.join('|')}`);
    }

    const idKey = String(doc.idKey || doc.filenameId || '').toLowerCase();
    if (idKey) {
      const key = `${doc.kind}\u0000${idKey}`;
      if (idSeen.has(key)) err(doc.path, 'duplicate-id', `duplicate ${doc.kind} id "${doc.idKey || doc.filenameId}" (also ${idSeen.get(key)})`);
      else idSeen.set(key, doc.path);
    }

    const localDefinitions = doc.kind === 'capability' ? doc.requirements : doc.kind === 'change' ? doc.newRequirements : [];
    const localSeen = new Set();
    for (const req of localDefinitions) {
      if (localSeen.has(req)) err(doc.path, 'duplicate-requirement', `requirement "${req}" is defined more than once in this document`);
      localSeen.add(req);
    }
    for (const req of doc.definedRequirements) {
      const key = req.toUpperCase();
      if (!reqDefs.has(key)) reqDefs.set(key, []);
      reqDefs.get(key).push(doc.path);
      if (!/^REQ-[A-Z0-9]+(?:-[A-Z0-9]+)*-\d{3}$/.test(req)) warn(doc.path, 'requirement-format', `requirement id "${req}" does not match REQ-<AREA>-<NNN>`);
    }

    // Links resolve, and supersession is symmetric when both docs are in the corpus.
    for (const [field, links] of [['decisions', doc.decisions], ['supersedes', doc.supersedes], ['superseded_by', doc.supersededBy]]) {
      for (const link of links) {
        if (isExternalLink(link)) { warn(doc.path, 'external-link', `${field} link "${link}" is not a relative corpus link`); continue; }
        const target = resolveLink(doc.path, link, fileExists);
        if (!target) { err(doc.path, 'link', `${field} link "${link}" does not resolve to an existing file`); continue; }
        const other = byPath.get(target);
        if (!other) continue;
        if (field === 'supersedes' && !other.supersededBy.some((l) => resolveLink(other.path, l, fileExists) === doc.path)) {
          err(doc.path, 'supersession', `"${other.path}" does not point back via superseded_by`);
        }
        if (field === 'superseded_by' && !other.supersedes.some((l) => resolveLink(other.path, l, fileExists) === doc.path)) {
          err(doc.path, 'supersession', `"${other.path}" does not point back via supersedes`);
        }
      }
    }
    if (doc.status === 'superseded' && !doc.supersededBy.length) warn(doc.path, 'supersession', 'status is superseded but superseded_by is empty');

    if (doc.kind === 'capability' && doc.status === 'active') {
      if (!doc.owner) err(doc.path, 'capability', 'active capability needs an owner');
      if (!doc.lastVerified) err(doc.path, 'capability', 'active capability needs last_verified');
      else if (!isDate(doc.lastVerified)) err(doc.path, 'capability', `last_verified "${doc.lastVerified}" is not a YYYY-MM-DD date`);
      if (!doc.requirements.length) err(doc.path, 'capability', 'active capability needs at least one requirement id');
    }

    if (doc.kind === 'change' && doc.status === 'shipped') {
      if (!doc.tests.length) err(doc.path, 'shipped-change', 'shipped change has no tests');
      if (!doc.symbols.length) err(doc.path, 'shipped-change', 'shipped change has no symbols');
      if (!doc.acceptanceItems.length && !doc.acceptance.trim()) err(doc.path, 'shipped-change', 'shipped change has no acceptance criteria');
      if (/\bTODO\b/.test(doc.text)) err(doc.path, 'shipped-change', 'shipped change still contains TODO markers');
      if (!doc.pr && !doc.verifiedAt) err(doc.path, 'shipped-change', 'shipped change needs pr or verified_at');
    }
  }

  for (const [req, files] of [...reqDefs.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (files.length > 1) {
      for (const file of files) err(file, 'duplicate-requirement', `requirement "${req}" is defined by ${files.length} documents (${files.join(', ')})`);
    }
  }

  // Capability-update rule: a shipped change (or one in the changed files) without internal or
  // docs-only must be accompanied by a capability doc that shares its area.
  const capabilities = sortedDocs.filter((d) => d.kind === 'capability');
  const changeTargets = sortedDocs.filter((d) => d.kind === 'change' && (d.status === 'shipped' || (changedSet?.has(d.path))));
  for (const change of changeTargets) {
    if (change.tags.includes('internal') || change.tags.includes('docs-only')) continue;
    const inChanged = changedSet?.has(change.path);
    const pool = inChanged ? capabilities.filter((d) => changedSet.has(d.path)) : capabilities;
    if (!pool.some((d) => areaOverlap(d.area, change.area))) {
      err(change.path, 'capability-update', inChanged
        ? 'change touches an area with no capability doc in the changed files; update the capability or tag the change internal/docs-only'
        : 'shipped change has no capability doc sharing its area; update the capability or tag the change internal/docs-only');
    }
  }

  const compare = (a, b) => a.file.localeCompare(b.file) || a.rule.localeCompare(b.rule) || a.message.localeCompare(b.message);
  errors.sort(compare);
  warnings.sort(compare);
  return { ok: errors.length === 0, errors, warnings };
}

