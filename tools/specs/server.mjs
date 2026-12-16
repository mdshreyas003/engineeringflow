// Read-only local console for the spec corpus and the developer's local records. Binds to
// 127.0.0.1 only; every non-GET/HEAD request is 405. The corpus index is computed in memory on
// each request, so serving never writes to the repository.

import http from 'node:http';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { STAGE_INFO, parseJournal } from '../flow/flowlib.mjs';
import { KINDS, normalizeRel, searchDocs, toPosix } from './corpus.mjs';
import { engineeringHome, indexInfo, itemFileMap, loadConfig, loadCorpus, loadPolicy, localItems } from './store.mjs';

const JSON_TYPE = 'application/json; charset=utf-8';
const TEXT_EXT = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.json', '.md', '.py', '.cs', '.java', '.go',
  '.rb', '.php', '.sql', '.yml', '.yaml', '.html', '.css', '.scss', '.sh', '.ps1', '.txt', '.xml', '.toml']);

function send(res, status, body, type = JSON_TYPE, head = false) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'no-store' });
  res.end(head ? undefined : buf);
}

const sendJson = (res, status, value, head) => send(res, status, `${JSON.stringify(value, null, 2)}\n`, JSON_TYPE, head);

function brief(state) {
  return {
    id: state.id,
    type: state.type,
    title: state.title,
    stage: state.stage,
    next: STAGE_INFO[state.stage] ?? null,
    nextAction: STAGE_INFO[state.stage] ?? null,
    updated: state.updatedAt,
    updatedAt: state.updatedAt,
    pr: state.pr ?? null,
    branch: state.branch ?? null,
    worktree: state.worktree ?? null,
    url: state.url ?? null,
  };
}

function findChange(docs, id) {
  const key = String(id);
  return docs.find((d) => d.kind === 'change' && (d.idKey === key || d.workItemKey === key || d.filenameId === key)) ?? null;
}

function scanRepo(root) {
  const files = [];
  let total = 0;
  let truncated = false;
  const walk = (dir) => {
    if (files.length >= 2000 || total > 8 * 1024 * 1024) { truncated = true; return; }
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === '.git' || entry.name === '.engineering' || entry.name === 'node_modules'
        || entry.name === '.worktrees' || entry.name === 'coverage' || entry.name === 'dist' || entry.name === 'build') continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && TEXT_EXT.has(extname(entry.name).toLowerCase())) {
        try {
          const st = statSync(full);
          if (st.size > 512 * 1024) continue;
          const text = readFileSync(full, 'utf8');
          files.push(toPosix(relative(root, full)));
          total += Buffer.byteLength(text, 'utf8');
        } catch {
          // unreadable or binary; skip
        }
      }
      if (files.length >= 2000 || total > 8 * 1024 * 1024) { truncated = true; return; }
    }
  };
  walk(resolve(root));
  return { files, truncated };
}

function capabilitiesReport(root, docs) {
  const scan = scanRepo(root);
  const hay = scan.files.map((rel) => {
    try { return readFileSync(join(root, rel), 'utf8'); } catch { return ''; }
  }).join('\n');
  const lowerHay = hay.toLowerCase();
  const capabilities = docs.filter((d) => d.kind === 'capability').sort((a, b) => a.path.localeCompare(b.path)).map((doc) => {
    const drift = [];
    for (const symbol of doc.symbols) {
      const found = hay.includes(symbol) || lowerHay.includes(symbol.toLowerCase());
      if (!found) drift.push({ rule: 'missing-symbol', value: symbol, message: `symbol "${symbol}" was not found by the simple repository text scan` });
    }
    for (const test of doc.tests) {
      const found = existsSync(join(root, test)) || hay.includes(test) || lowerHay.includes(test.toLowerCase())
        || hay.includes(basename(test));
      if (!found) drift.push({ rule: 'missing-test', value: test, message: `test "${test}" was not found by path or simple text scan` });
    }
    return {
      path: doc.path, id: doc.id ?? null, title: doc.title, status: doc.status, area: doc.area,
      owner: doc.owner, lastVerified: doc.lastVerified, last_verified: doc.lastVerified,
      requirements: doc.requirements, drift,
    };
  });
  return {
    capabilities,
    driftCheck: 'Heuristic: symbols and tests are looked up by a lightweight text scan of the repository; verify before treating a warning as drift.',
    scanned: { files: scan.files.length, truncated: scan.truncated },
  };
}

function safeDocPath(root, raw) {
  if (!raw || String(raw).includes('\u0000')) return null;
  const normalized = String(raw).replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) return null;
  const rel = normalizeRel(normalized);
  if (!rel.startsWith('.engineering/') || rel.startsWith('.engineering/.index/')) return null;
  const abs = resolve(root, rel);
  const rr = relative(root, abs);
  if (rr.startsWith('..') || isAbsolute(rr)) return null;
  return rel;
}

function htmlPage() {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>engineeringflow · spec corpus</title>
<style>
  :root { color-scheme: light dark; --fg:#1f2328; --muted:#656d76; --bg:#fff; --line:#d0d7de; --accent:#0969da; }
  @media (prefers-color-scheme: dark) { :root { --fg:#e6edf3; --muted:#8b949e; --bg:#0d1117; --line:#30363d; --accent:#4493f8; } }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 24px; font: 14px/1.5 ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif; color: var(--fg); background: var(--bg); }
  main { max-width: 980px; margin: 0 auto; }
  h1 { font-size: 18px; margin: 0 0 4px; }
  h2 { font-size: 14px; margin: 28px 0 8px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); }
  .sub { color: var(--muted); margin: 0 0 20px; }
  form { display: flex; gap: 8px; flex-wrap: wrap; margin: 8px 0 16px; }
  input, select { padding: 6px 8px; border: 1px solid var(--line); border-radius: 6px; background: transparent; color: inherit; }
  input[type=search] { flex: 1 1 260px; }
  button { padding: 6px 12px; border: 1px solid var(--line); border-radius: 6px; background: transparent; color: inherit; cursor: pointer; }
  ul { list-style: none; padding: 0; margin: 0; }
  li { border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; margin: 0 0 8px; }
  .title { font-weight: 600; }
  .meta { color: var(--muted); font-size: 12px; margin-top: 2px; }
  code { font: 12px ui-monospace, SFMono-Regular, Consolas, monospace; }
  .empty { color: var(--muted); }
</style>
</head>
<body>
<main>
  <h1>engineeringflow</h1>
  <p class="sub">Read-only: local work items and the committed spec corpus. Nothing is written.</p>
  <h2>Work items</h2>
  <ul id="items"><li class="empty">Loading…</li></ul>
  <h2>Spec corpus</h2>
  <form id="search">
    <input type="search" name="q" placeholder="Search requirements, decisions, symbols…" autocomplete="off">
    <select name="kind"><option value="">any kind</option><option>capability</option><option>change</option><option>adr</option></select>
    <select name="status"><option value="">any status</option><option>active</option><option>shipped</option><option>draft</option><option>accepted</option></select>
    <button type="submit">Find</button>
  </form>
  <ul id="results"><li class="empty">Type a query or press Find to list the corpus.</li></ul>
</main>
<script>
const $ = (id) => document.getElementById(id);
const el = (tag, text) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; return n; };
function meta(text) { const p = el('p'); p.className = 'meta'; p.textContent = text; return p; }
async function getJson(url) { const r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }
async function loadItems() {
  const box = $('items'); box.replaceChildren();
  try {
    const data = await getJson('/api/items');
    if (!data.items.length) { box.append(el('li', 'No local work items.')); return; }
    for (const item of data.items) {
      const li = el('li'); li.append(el('span', item.id + ' · ' + item.title), meta(item.stage + ' · ' + (item.next || '') + (item.pr ? ' · PR ' + item.pr : '')));
      box.append(li);
    }
  } catch (err) { box.replaceChildren(el('li', 'Could not load items: ' + err.message)); }
}
async function search(event) {
  if (event) event.preventDefault();
  const form = new FormData($('search'));
  const params = new URLSearchParams();
  for (const key of ['q', 'kind', 'status']) { const value = form.get(key); if (value) params.set(key, value); }
  const box = $('results'); box.replaceChildren(el('li', 'Searching…'));
  try {
    const data = await getJson('/api/specs?' + params.toString());
    box.replaceChildren();
    if (!data.results.length) { box.append(el('li', data.reason || 'No matches.')); return; }
    for (const r of data.results) {
      const li = el('li');
      li.append(el('span', r.title + '  '), el('code', r.path));
      li.append(meta(r.kind + ' · ' + r.status + ' · ' + r.heading + ':' + r.line + ' · score ' + r.score));
      li.append(meta((r.includedBecause || []).join(' · ')));
      box.append(li);
    }
  } catch (err) { box.replaceChildren(el('li', 'Search failed: ' + err.message)); }
}
$('search').addEventListener('submit', search);
loadItems();
</script>
</body>
</html>`;
}

async function handle(req, res, { root, home }) {
  const head = req.method === 'HEAD';
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return sendJson(res, 405, { error: 'method not allowed; this console is read-only' }, head);
  }
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const path = url.pathname.replace(/\/+$/, '') || '/';

  if (path === '/') return send(res, 200, htmlPage(), 'text/html; charset=utf-8', head);

  if (path === '/api/items') {
    const data = localItems(root, home);
    return sendJson(res, 200, { repo: data.repo, home: data.home, items: data.items.map((i) => brief(i.state)) }, head);
  }
  const itemMatch = path.match(/^\/api\/items\/([^/]+)$/);
  if (itemMatch) {
    const id = decodeURIComponent(itemMatch[1]);
    const corpus = loadCorpus(root, { writeIndex: false, reuse: false });
    const data = localItems(root, home);
    const found = data.items.find((i) => String(i.state.id) === id);
    const changeSpec = findChange(corpus.docs, id);
    if (!found && !changeSpec) return sendJson(res, 404, { error: `no local record or change spec for ${id}` }, head);
    const entries = found?.state ? (() => {
      const file = join(found.dir, 'journal.md');
      return existsSync(file) ? parseJournal(readFileSync(file, 'utf8')) : [];
    })() : [];
    return sendJson(res, 200, {
      id: Number.isNaN(Number(id)) ? id : Number(id),
      record: found?.state ?? null,
      files: found ? itemFileMap(found.dir) : {},
      journalTail: entries.slice(-5),
      changeSpec,
    }, head);
  }

  if (path === '/api/specs') {
    const corpus = loadCorpus(root, { writeIndex: false, reuse: false });
    const q = url.searchParams.get('q') ?? '';
    const filters = { area: url.searchParams.get('area') ?? '', kind: url.searchParams.get('kind') ?? '', status: url.searchParams.get('status') ?? '' };
    const limit = Number(url.searchParams.get('limit') ?? 20);
    if (corpus.exists) {
      let results = [];
      try {
        results = searchDocs(corpus, { query: q, ...filters, limit: Number.isInteger(limit) && limit > 0 ? limit : 20 });
      } catch (err) {
        return sendJson(res, 400, { error: err.message }, head);
      }
      return sendJson(res, 200, { query: q, filters, total: results.length, results }, head);
    }
    return sendJson(res, 200, { query: q, filters, total: 0, results: [], reason: `no .engineering corpus at ${join(root, '.engineering')}` }, head);
  }
  const specMatch = path.match(/^\/api\/specs\/([^/]+)\/([^/]+)$/);
  if (specMatch) {
    const kind = decodeURIComponent(specMatch[1]);
    const id = decodeURIComponent(specMatch[2]);
    if (!KINDS.includes(kind)) return sendJson(res, 404, { error: `unknown kind "${kind}"` }, head);
    const corpus = loadCorpus(root, { writeIndex: false, reuse: false });
    const doc = corpus.docs.find((d) => d.kind === kind && (d.idKey === id || d.filenameId === id));
    if (!doc) return sendJson(res, 404, { error: `${kind} "${id}" not found` }, head);
    return sendJson(res, 200, doc, head);
  }

  if (path === '/api/doc') {
    const rel = safeDocPath(root, url.searchParams.get('path'));
    if (!rel) return sendJson(res, 400, { error: 'path must be a document inside .engineering/' }, head);
    const corpus = loadCorpus(root, { writeIndex: false, reuse: false });
    const doc = corpus.docs.find((d) => d.path === rel);
    if (!doc) return sendJson(res, 404, { error: `document "${rel}" not found` }, head);
    return sendJson(res, 200, doc, head);
  }

  if (path === '/api/capabilities') {
    const corpus = loadCorpus(root, { writeIndex: false, reuse: false });
    if (!corpus.exists) return sendJson(res, 200, { capabilities: [], reason: `no .engineering corpus at ${join(root, '.engineering')}` }, head);
    return sendJson(res, 200, capabilitiesReport(root, corpus.docs), head);
  }

  if (path === '/api/policy') {
    return sendJson(res, 200, loadPolicy(root).value ?? {}, head);
  }

  if (path === '/api/health') {
    const corpus = loadCorpus(root, { writeIndex: false, reuse: false });
    const config = loadConfig(root);
    const policy = loadPolicy(root);
    const index = indexInfo(root);
    return sendJson(res, 200, {
      ok: true,
      root,
      readOnly: true,
      corpus: { path: '.engineering', exists: corpus.exists, docs: corpus.docs.length, files: corpus.files.length },
      index,
      indexAgeSeconds: index.ageSeconds,
      indexedAt: index.indexedAt,
      config: { path: '.engineering/config.json', exists: config.exists, valid: config.valid, error: config.error },
      policy: { path: '.engineering/policy.json', exists: policy.exists, valid: policy.valid },
    }, head);
  }

  return sendJson(res, 404, { error: 'not found' }, head);
}

export function createServer({ root = process.cwd(), home = engineeringHome() } = {}) {
  const repo = resolve(root);
  return http.createServer((req, res) => {
    handle(req, res, { root: repo, home }).catch((err) => {
      if (!res.headersSent) sendJson(res, 500, { error: err.message });
      else res.end();
    });
  });
}

export function startServer({ root = process.cwd(), port = 0, home } = {}) {
  return new Promise((resolvePromise, reject) => {
    const server = createServer({ root, home: home ?? engineeringHome() });
    server.once('error', reject);
    // Local only, by design: the console has no authentication and must not listen on a LAN address.
    server.listen(port, '127.0.0.1', () => {
      const address = server.address();
      resolvePromise({
        server,
        host: '127.0.0.1',
        port: address.port,
        url: `http://127.0.0.1:${address.port}`,
        close: () => new Promise((res, rej) => server.close((err) => (err ? rej(err) : res()))),
      });
    });
  });
}
