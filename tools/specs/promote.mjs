// Delivery promotion: distil the local storyline (journal decisions + spec) into a committed
// change spec, and optionally an ADR draft. Dry run by default; --write needs the developer's
// approval in their own words.

import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { journalEntry, parseJournal, slugify } from '../flow/flowlib.mjs';
import { findSection, parseDoc, requirementIds, toPosix } from './corpus.mjs';
import { corpusDir, loadCorpus, writeFileAtomic } from './store.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const TEMPLATES = join(HERE, '..', '..', 'templates');

const relToRoot = (root, abs) => toPosix(relative(root, abs));

export function yamlScalar(value) {
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  const s = String(value ?? '');
  if (!s) return '""';
  if (/^[A-Za-z0-9_./-]+$/.test(s) && !/^(true|false|null|yes|no)$/i.test(s)) return s;
  return JSON.stringify(s);
}

export const yamlList = (values) => `[${(Array.isArray(values) ? values : values ? [values] : []).map(yamlScalar).join(', ')}]`;

export function renderTemplate(template, values) {
  return String(template).replace(/\{\{(\w+)\}\}/g, (all, key) => (key in values ? String(values[key]) : all));
}

const splitInputList = (value) => {
  if (value === undefined || value === null || value === '') return [];
  if (Array.isArray(value)) return value.flatMap(splitInputList);
  return String(value).split(',').map((s) => s.trim()).filter(Boolean);
};

const sectionText = (doc, names) => {
  for (const name of names) {
    const section = findSection(doc, name);
    if (section?.text) return section.text.trim();
  }
  return '';
};

const bullets = (doc, names) => sectionText(doc, names).split('\n')
  .map((line) => line.trim())
  .filter((line) => /^[-*+]\s+/.test(line))
  .map((line) => line.replace(/^[-*+]\s+/, '').trim())
  .filter(Boolean);

// One journal decision as a bullet; keep multi-line text indented under it.
export function distillDecisions(entries = []) {
  return entries
    .filter((e) => e.kind === 'decision' && String(e.text ?? '').trim())
    .map((entry) => {
      const lines = String(entry.text).trim().split('\n');
      const first = lines[0].replace(/^\s*[-*+]\s+/, '');
      return `- ${first}${lines.slice(1).map((l) => `\n  ${l}`).join('')}`;
    })
    .join('\n');
}

export function nextAdrNumber(root) {
  const dir = join(corpusDir(root), 'adr');
  if (!existsSync(dir)) return 1;
  let max = 0;
  for (const name of readdirSync(dir)) {
    const m = name.match(/^(\d{4})-/);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max + 1;
}

function readTemplate(name, fallback) {
  try {
    return readFileSync(join(TEMPLATES, name), 'utf8');
  } catch {
    return fallback;
  }
}

const CHANGE_FALLBACK = `---
kind: change
id: {{id}}
title: {{title_yaml}}
status: {{status}}
work_item: {{work_item}}
area: {{area}}
risk: {{risk}}
owner: {{owner}}
requirements: {{requirements}}
new_requirements: {{new_requirements}}
decisions: {{decisions}}
symbols: {{symbols}}
tests: {{tests}}
supersedes: []
superseded_by: []
pr: {{pr}}
verified_at: {{verified_at}}
tags: {{tags}}
---

# {{title}}

## Problem

{{problem}}

## Change

{{change}}

## Acceptance criteria

{{acceptance}}

## Decisions

{{decisions_body}}

## Verification

{{verification}}
`;

const ADR_FALLBACK = `---
kind: adr
id: "{{id}}"
title: {{title_yaml}}
status: accepted
area: {{area}}
decisions: []
supersedes: []
superseded_by: []
date: {{date}}
---

# {{title}}

## Context

{{context}}

## Decision

{{decision}}

## Consequences

{{consequences}}
`;

function existingChange(root, id, docs) {
  const idKey = String(id);
  const doc = docs
    .filter((d) => d.kind === 'change' && (d.idKey === idKey || d.workItemKey === idKey || d.filenameId === idKey))
    .sort((a, b) => a.path.localeCompare(b.path))[0];
  if (doc) return doc.path;
  const dir = join(corpusDir(root), 'specs', 'changes');
  if (!existsSync(dir)) return null;
  const file = readdirSync(dir).find((name) => new RegExp(`^${idKey}-.+\\.md$`).test(name));
  return file ? relToRoot(root, join(dir, file)) : null;
}

export function promoteItem({
  root, itemId, record, recordPaths, journalText, specText, verifyText,
  adrSlug, title: titleArg, area: areaArg, note, write = false, now,
}) {
  if (write && !String(note ?? '').trim()) {
    throw new Error('promote --write needs --note "<your approval in your own words>"');
  }
  const corpus = loadCorpus(root, { writeIndex: false });
  const existingRel = existingChange(root, itemId, corpus.docs);
  const existingDoc = existingRel ? corpus.docs.find((d) => d.path === existingRel) : null;
  const existingContent = existingRel && existsSync(join(root, existingRel)) ? readFileSync(join(root, existingRel), 'utf8') : null;

  const id = Number(itemId);
  const title = String(titleArg ?? record.title ?? `Work item ${id}`).trim() || `Work item ${id}`;
  const area = splitInputList(areaArg).length ? splitInputList(areaArg)
    : (existingDoc?.area?.length ? existingDoc.area : splitInputList(record.area));
  const spec = parseDoc('spec.md', specText ?? '');
  const journal = parseJournal(journalText ?? '');
  const requirements = [...new Set([
    ...(existingDoc?.requirements ?? []),
    ...(Array.isArray(record.requirements) ? record.requirements : splitInputList(record.requirements)),
    ...requirementIds(specText ?? ''),
  ])];
  const newRequirements = [...new Set([...(existingDoc?.newRequirements ?? []), ...(Array.isArray(record.newRequirements) ? record.newRequirements : [])])];
  const specSymbols = bullets(spec, ['symbols', 'code']);
  const specTests = bullets(spec, ['tests', 'test map']);
  const symbols = existingDoc?.symbols?.length ? existingDoc.symbols : specSymbols;
  const tests = existingDoc?.tests?.length ? existingDoc.tests : specTests;
  const tags = existingDoc?.tags?.length ? existingDoc.tags : (Array.isArray(record.tags) ? record.tags : splitInputList(record.tags));
  const owner = existingDoc?.owner || record.owner || record.assigned || '';
  const status = existingDoc?.status || 'draft';
  const risk = existingDoc?.risk || record.risk || 'low';
  const decisionsBody = distillDecisions(journal)
    || sectionText(existingDoc ?? { sections: [] }, ['decisions'])
    || '_No decisions recorded yet._';

  const slug = slugify(title) || 'change';
  const changePath = existingRel ?? `.engineering/specs/changes/${id}-${slug}.md`;
  let adrPath = null;
  let adrContent = null;
  let adrLink = null;
  if (adrSlug) {
    const number = String(nextAdrNumber(root)).padStart(4, '0');
    const adrName = `${number}-${slugify(adrSlug) || 'decision'}`;
    adrPath = `.engineering/adr/${adrName}.md`;
    adrLink = `../../adr/${adrName}.md`;
    adrContent = renderTemplate(readTemplate('adr.md', ADR_FALLBACK), {
      id: number,
      title: `Decision: ${title}`,
      title_yaml: yamlScalar(`Decision: ${title}`),
      area: yamlList(area),
      date: now.slice(0, 10),
      context: sectionText(spec, ['problem', 'purpose', 'context']) || title,
      decision: distillDecisions(journal) || '_Describe the decision._',
      consequences: sectionText(spec, ['verification', 'consequences']) || '_Describe the consequences and trade-offs._',
    });
  }

  const existingDecisions = [...(existingDoc?.decisions ?? [])];
  const decisions = adrLink && !existingDecisions.includes(adrLink) ? [...existingDecisions, adrLink] : existingDecisions;
  const values = {
    id,
    title,
    title_yaml: yamlScalar(title),
    status,
    work_item: id,
    area: yamlList(area),
    risk,
    owner: yamlScalar(owner),
    requirements: yamlList(requirements),
    new_requirements: yamlList(newRequirements),
    decisions: yamlList(decisions),
    symbols: yamlList(symbols),
    tests: yamlList(tests),
    pr: existingDoc?.pr ?? '',
    verified_at: existingDoc?.verifiedAt ?? '',
    tags: yamlList(tags),
    problem: sectionText(spec, ['problem', 'purpose', 'context']) || title,
    change: sectionText(spec, ['change', 'approach', 'solution']) || '_Describe the change._',
    acceptance: spec.acceptance.trim()
      || sectionText(existingDoc ?? { sections: [] }, ['acceptance criteria'])
      || '- (to be defined)',
    decisions_body: decisionsBody,
    verification: String(verifyText ?? '').trim()
      || sectionText(spec, ['verification'])
      || sectionText(existingDoc ?? { sections: [] }, ['verification'])
      || '_Not verified yet._',
  };
  const changeContent = renderTemplate(readTemplate('change.md', CHANGE_FALLBACK), values);

  const files = [{
    path: changePath,
    content: changeContent.endsWith('\n') ? changeContent : `${changeContent}\n`,
    exists: existingContent !== null,
    action: existingContent === null ? 'create' : 'update',
    existing: existingContent,
    existingStatus: existingDoc?.status ?? (existingContent ? parseDoc(changePath, existingContent).status : ''),
  }];
  if (adrPath) {
    const adrExists = existsSync(join(root, adrPath));
    const adrExisting = adrExists ? readFileSync(join(root, adrPath), 'utf8') : null;
    files.push({
      path: adrPath,
      content: adrContent.endsWith('\n') ? adrContent : `${adrContent}\n`,
      exists: adrExists,
      action: adrExists ? 'create-conflict' : 'create',
      existing: adrExisting,
    });
  }

  for (const file of files) {
    if (file.existing === null || file.existing === file.content) continue;
    const mutableStatuses = ['draft', 'approved'];
    const conflict = file.action === 'create-conflict'
      ? `${file.path} already exists; refusing to overwrite an ADR`
      : !mutableStatuses.includes(file.existingStatus)
        ? `${file.path} already exists with status "${file.existingStatus || 'unknown'}"; change specs are immutable after shipping`
        : null;
    if (!conflict) continue;
    if (write) throw new Error(conflict);
    // A dry run still previews the generated content, but says clearly that --write would refuse.
    file.action = 'conflict';
    file.conflict = conflict;
  }

  const written = [];
  if (write) {
    for (const file of files) {
      if (file.existing === file.content) continue;
      writeFileAtomic(join(root, file.path), file.content);
      written.push(file.path);
    }
    const summary = `Promoted the storyline decisions to \`${changePath}\`${adrPath ? ` and drafted \`${adrPath}\`` : ''}. `
      + `Developer's approval: ${String(note).trim()}`;
    appendFileSync(recordPaths.journal, journalEntry({ now, stage: record.stage, kind: 'note', text: summary }));
    const next = {
      ...record,
      updatedAt: now,
      area: record.area ?? area[0] ?? null,
      promoted: { at: now, changeSpec: changePath, adr: adrPath ?? null, note: String(note).trim() },
    };
    writeFileAtomic(recordPaths.state, `${JSON.stringify(next, null, 2)}\n`);
  }

  return {
    dryRun: !write,
    id,
    title,
    area,
    status,
    changeSpec: changePath,
    adr: adrPath,
    decisions: journal.filter((e) => e.kind === 'decision').length,
    files: files.map(({ path, content, action, exists, conflict }) => ({ path, content, action, exists, ...(conflict ? { conflict } : {}) })),
    ...(write ? { written } : {}),
    next: write
      ? `Review and commit ${changePath}${adrPath ? ` with ${adrPath}` : ''}; then run "flow spec lint".`
      : files.some((f) => f.conflict)
        ? 'Nothing was written; an existing shipped change or ADR conflicts with this promotion.'
        : `Re-run with --write --note "<your approval>" to write ${changePath}${adrPath ? ` and ${adrPath}` : ''}.`,
  };
}
