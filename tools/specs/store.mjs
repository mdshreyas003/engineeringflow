// File-system side of the spec corpus: walking .engineering/, incremental hashing, atomic index
// writes, pack caching and the few local-record reads the read-only console needs.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { parseRemote } from '../ado/lib.mjs';
import { buildGraph, buildIndex, linkCandidates, parseDoc, toPosix } from './corpus.mjs';

export const ENGINEERING = '.engineering';
export const INDEX = join(ENGINEERING, '.index');

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const relTo = (root, abs) => toPosix(relative(root, abs));

export const corpusDir = (root) => join(resolve(root), ENGINEERING);
export const indexDir = (root) => join(resolve(root), INDEX);

export function writeFileAtomic(file, content) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, content);
  renameSync(tmp, file);
}

// Every committed file under .engineering/ except the generated .index directory.
function walkCorpus(dir, root) {
  const out = [];
  if (!existsSync(dir)) return out;
  const walk = (abs) => {
    for (const entry of readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === '.index' || entry.name === '.git' || entry.name === 'node_modules') continue;
      const full = join(abs, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) out.push(relTo(root, full));
    }
  };
  walk(dir);
  return out.sort();
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

export function loadConfig(root) {
  const file = join(corpusDir(root), 'config.json');
  if (!existsSync(file)) return { exists: false, valid: true, value: {}, error: null };
  try {
    const value = JSON.parse(readFileSync(file, 'utf8'));
    const valid = value !== null && typeof value === 'object' && !Array.isArray(value);
    return { exists: true, valid, value: valid ? value : {}, error: valid ? null : 'config.json must contain an object' };
  } catch (err) {
    return { exists: true, valid: false, value: {}, error: err.message };
  }
}

export function loadPolicy(root) {
  const file = join(corpusDir(root), 'policy.json');
  if (!existsSync(file)) return { exists: false, valid: true, value: {} };
  try {
    const value = JSON.parse(readFileSync(file, 'utf8'));
    return { exists: true, valid: true, value };
  } catch {
    return { exists: true, valid: false, value: {} };
  }
}

// Load the corpus. With incremental reuse, unchanged documents are taken from the previous
// docs.json; --full (full=true) ignores the manifest. Writes manifest/docs/terms/graph when asked.
export function loadCorpus(root, { full = false, writeIndex = true, reuse = true } = {}) {
  const repo = resolve(root);
  const dir = corpusDir(repo);
  const exists = existsSync(dir);
  const base = {
    root: repo, dir: relTo(repo, dir) || ENGINEERING, exists, files: [], manifest: null, docs: [],
    index: buildIndex([]), graph: { version: 1, nodes: [], edges: [] }, built: { parsed: 0, reused: 0, removed: 0, wrote: false },
    config: loadConfig(repo), policy: loadPolicy(repo),
  };
  if (!exists) return base;

  const files = walkCorpus(dir, repo);
  const hashes = {};
  const contents = {};
  for (const rel of files) {
    const buf = readFileSync(join(repo, rel));
    hashes[rel] = sha256(buf);
    contents[rel] = buf.toString('utf8');
  }
  const manifest = { version: 1, files: hashes };

  const oldManifest = full ? null : readJson(join(indexDir(repo), 'manifest.json'));
  const oldDocsFile = full || !reuse ? null : readJson(join(indexDir(repo), 'docs.json'));
  const oldDocs = oldDocsFile?.docs ?? {};
  const manifestUsable = oldManifest && oldManifest.version === 1 && oldManifest.files && typeof oldManifest.files === 'object';

  const docs = [];
  let parsed = 0;
  let reused = 0;
  for (const rel of files.filter((f) => f.toLowerCase().endsWith('.md'))) {
    const canReuse = manifestUsable && oldManifest.files[rel] === hashes[rel] && oldDocs[rel];
    if (canReuse) {
      docs.push(oldDocs[rel]);
      reused++;
    } else {
      docs.push(parseDoc(rel, contents[rel]));
      parsed++;
    }
  }
  const oldFiles = manifestUsable ? Object.keys(oldManifest.files) : [];
  const removed = oldFiles.filter((f) => !(f in hashes)).length;
  const sortedDocs = docs.sort((a, b) => a.path.localeCompare(b.path));
  const index = buildIndex(sortedDocs);
  const graph = buildGraph(sortedDocs, { resolve: (docPath, link) => resolveLinkOnDisk(repo, docPath, link) });

  const result = {
    ...base,
    files,
    manifest,
    docs: sortedDocs,
    index,
    graph,
    built: { parsed, reused, removed, wrote: false },
  };
  if (writeIndex) {
    const out = indexDir(repo);
    writeFileAtomic(join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    writeFileAtomic(join(out, 'docs.json'), `${JSON.stringify({ version: 1, docs: Object.fromEntries(sortedDocs.map((d) => [d.path, d])) }, null, 2)}\n`);
    writeFileAtomic(join(out, 'terms.json'), `${JSON.stringify(index, null, 2)}\n`);
    writeFileAtomic(join(out, 'graph.json'), `${JSON.stringify(graph, null, 2)}\n`);
    result.built.wrote = true;
  }
  return result;
}

// Auto-build when missing or stale. Cheap enough to hash the small committed corpus every time.
export function ensureCorpus(root, { full = false, writeIndex = true } = {}) {
  return loadCorpus(root, { full, writeIndex, reuse: true });
}

function resolveLinkOnDisk(root, docPath, link) {
  for (const candidate of linkCandidates(docPath, link)) {
    if (existsSync(join(root, candidate))) return candidate;
  }
  return null;
}

export function corpusHash(corpus) {
  const files = corpus?.manifest?.files ?? {};
  return sha256(JSON.stringify(files));
}

export function packKey(corpus, options) {
  return sha256(JSON.stringify({ corpus: corpusHash(corpus), options }));
}

export function readPack(root, key) {
  const file = join(indexDir(root), 'packs', `${key}.json`);
  return existsSync(file) ? readJson(file) : null;
}

export function writePack(root, key, pack) {
  const file = join(indexDir(root), 'packs', `${key}.json`);
  writeFileAtomic(file, `${JSON.stringify(pack, null, 2)}\n`);
}

export function indexInfo(root) {
  const file = join(indexDir(root), 'manifest.json');
  if (!existsSync(file)) return { exists: false, path: INDEX, ageSeconds: null, indexedAt: null };
  const st = statSync(file);
  return { exists: true, path: INDEX, ageSeconds: Math.max(0, Math.round((Date.now() - st.mtimeMs) / 1000)), indexedAt: st.mtime.toISOString() };
}

// ---------- local records (read-only, same layout as flow.mjs) ----------

export function engineeringHome() {
  return resolve(process.env.ENGINEERINGFLOW_HOME || join(homedir(), '.engineeringflow'));
}

export function repoName(root) {
  const r = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: root, encoding: 'utf8' });
  if (r.status === 0) {
    const parsed = parseRemote(r.stdout.trim());
    if (parsed?.repository) return parsed.repository;
  }
  return basename(resolve(root));
}

export function localItems(root, home = engineeringHome()) {
  const repo = repoName(root);
  const dir = join(home, repo, 'items');
  if (!existsSync(dir)) return { repo, home, dir, items: [] };
  const items = readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => {
      const stateFile = join(dir, e.name, 'state.json');
      const state = existsSync(stateFile) ? readJson(stateFile) : null;
      return state ? { dir: join(dir, e.name), state } : null;
    })
    .filter(Boolean)
    .sort((a, b) => String(b.state.updatedAt ?? '').localeCompare(String(a.state.updatedAt ?? '')));
  return { repo, home, dir, items };
}

export function itemFileMap(itemDir) {
  const names = ['state.json', 'context.md', 'spec.md', 'journal.md', 'verify.md', 'pr.md', 'screenshots'];
  return Object.fromEntries(names.map((name) => [name, { path: join(itemDir, name), exists: existsSync(join(itemDir, name)) }]));
}
