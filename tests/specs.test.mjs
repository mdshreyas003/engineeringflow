// node --test tests/
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { newState, journalEntry } from '../tools/flow/flowlib.mjs';
import {
  buildContext, buildIndex, lintCorpus, parseDoc, parseFrontMatter, searchDocs,
} from '../tools/specs/corpus.mjs';
import { startServer } from '../tools/specs/server.mjs';
import { loadCorpus } from '../tools/specs/store.mjs';

const FLOW = join(dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'flow', 'flow.mjs');
const T0 = '2026-12-01T10:00:00Z';

const tmp = (prefix = 'ef-specs-') => mkdtempSync(join(tmpdir(), prefix));
const put = (root, rel, text) => {
  const file = join(root, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const flow = (root, args, home) => {
  const r = spawnSync(process.execPath, [FLOW, ...args], {
    cwd: root, encoding: 'utf8', env: { ...process.env, ENGINEERINGFLOW_HOME: home },
  });
  return { code: r.status, out: r.stdout ? JSON.parse(r.stdout) : null, err: r.stderr };
};

const CAP_PAY = `---
kind: capability
id: payments
title: Payments capability
status: active
area: [payments]
owner: team-payments
last_verified: 2026-12-01
requirements: [REQ-PAY-001, REQ-PAY-002]
decisions: [../../adr/0001-snapshot-reader.md]
symbols: [paymentReader, retryPolicy]
tests: [tests/payments.test.mjs]
supersedes: []
superseded_by: []
---

# Payments capability

## Requirements

- **REQ-PAY-001** a card is never charged twice.
- **REQ-PAY-002** captures are retried at most three times.

## Invariants

The snapshot reader is the only source of idempotency.
`;

const CAP_LEGACY = `---
kind: capability
id: legacy-payments
title: Legacy payments
status: retired
area: [payments]
requirements: [REQ-OLD-001]
---

# Legacy payments

Retired.
`;

const ADR = `---
kind: adr
id: "0001"
title: Snapshot reader
status: accepted
area: [payments]
decisions: []
supersedes: []
superseded_by: []
date: 2026-11-20
---

# Snapshot reader

## Context

Payments are retried.

## Decision

Use the snapshot reader for idempotency.
`;

const CHANGE_42 = `---
kind: change
id: 42
title: Retry payment captures
status: draft
work_item: 42
area: [payments]
risk: medium
owner: dev
requirements: [REQ-PAY-001]
new_requirements: []
decisions: [../../adr/0001-snapshot-reader.md]
symbols: [paymentReader]
tests: [tests/payments.test.mjs]
supersedes: []
superseded_by: []
pr:
verified_at:
tags: []
---

# Retry payment captures

## Problem

Captures fail on timeouts.

## Change

Retry the capture through the snapshot reader.

## Acceptance criteria

- Retries are capped at three.
- A duplicate charge never happens.

## Decisions

Use the snapshot reader for idempotency.

## Verification

Run the payment tests.

## Open questions

- Which timeout should be the default?
`;

const CHANGE_43 = `---
kind: change
id: 43
title: Saved cards
status: shipped
work_item: 43
area: [payments]
risk: low
owner: dev
requirements: [REQ-PAY-002]
new_requirements: []
decisions: []
symbols: [savedCards]
tests: [tests/saved-cards.test.mjs]
supersedes: []
superseded_by: []
pr: 99
verified_at: 2026-11-28
tags: []
---

# Saved cards

## Problem

Cards must be reusable.

## Change

Store a token.

## Acceptance criteria

- A saved card can be charged.

## Decisions

Tokens are opaque to the app.

## Verification

Verified by hand.
`;

function makeCorpus(root) {
  put(root, '.engineering/specs/capabilities/payments.md', CAP_PAY);
  put(root, '.engineering/specs/capabilities/legacy-payments.md', CAP_LEGACY);
  put(root, '.engineering/adr/0001-snapshot-reader.md', ADR);
  put(root, '.engineering/specs/changes/42-retry-payment-captures.md', CHANGE_42);
  put(root, '.engineering/specs/changes/43-saved-cards.md', CHANGE_43);
  put(root, '.engineering/glossary.md', '# Glossary\n\n- capture: take the money.\n');
  put(root, '.engineering/config.json', '{ "owner": "team-payments" }\n');
}

test('front matter: scalars, lists, quotes, booleans, numbers and errors', () => {
  const fm = parseFrontMatter([
    '---',
    'kind: change',
    'title: "A: title"',
    'flags: [a, "b c", 3, true]',
    'ok: true',
    'count: 2',
    '---',
    '',
    '# Body',
    '',
    'Text.',
  ].join('\n'));
  assert.equal(fm.present, true);
  assert.equal(fm.data.kind, 'change');
  assert.equal(fm.data.title, 'A: title');
  assert.deepEqual(fm.data.flags, ['a', 'b c', 3, true]);
  assert.equal(fm.data.ok, true);
  assert.equal(fm.data.count, 2);
  assert.match(fm.body, /# Body/);
  assert.equal(fm.errors.length, 0);

  const plain = parseFrontMatter('no front matter');
  assert.equal(plain.present, false);
  assert.equal(plain.body, 'no front matter');

  const broken = parseFrontMatter('---\nkind: change\n');
  assert.equal(broken.present, true);
  assert.match(broken.errors[0], /unterminated/);

  const badLine = parseFrontMatter('---\nkind: change\nnot a pair\n---\n');
  assert.match(badLine.errors[0], /expected/);
});

test('index: deterministic, incremental, auto-built by find, --full reparses', () => {
  const root = tmp();
  const home = join(root, '.home');
  try {
    makeCorpus(root);
    const first = flow(root, ['index', '--root', root], home);
    assert.equal(first.code, 0, first.err);
    assert.equal(first.out.exists, true);
    assert.equal(first.out.parsed, 6);
    assert.equal(first.out.reused, 0);
    const indexDir = join(root, '.engineering', '.index');
    const a = {
      docs: readFileSync(join(indexDir, 'docs.json'), 'utf8'),
      terms: readFileSync(join(indexDir, 'terms.json'), 'utf8'),
      graph: readFileSync(join(indexDir, 'graph.json'), 'utf8'),
    };
    const second = flow(root, ['index', '--root', root], home);
    assert.equal(second.out.parsed, 0);
    assert.equal(second.out.reused, 6);
    assert.deepEqual({
      docs: readFileSync(join(indexDir, 'docs.json'), 'utf8'),
      terms: readFileSync(join(indexDir, 'terms.json'), 'utf8'),
      graph: readFileSync(join(indexDir, 'graph.json'), 'utf8'),
    }, a);

    put(root, '.engineering/specs/capabilities/payments.md', CAP_PAY.replace('Payments capability', 'Payments capability v2'));
    const third = flow(root, ['index', '--root', root], home);
    assert.equal(third.out.parsed, 1);
    assert.equal(third.out.reused, 5);
    assert.match(readFileSync(join(indexDir, 'docs.json'), 'utf8'), /Payments capability v2/);

    const full = flow(root, ['index', '--root', root, '--full'], home);
    assert.equal(full.out.parsed, 6);
    assert.equal(full.out.reused, 0);

    rmSync(indexDir, { recursive: true, force: true });
    const found = flow(root, ['find', 'payments', '--root', root], home);
    assert.equal(found.code, 0, found.err);
    assert.ok(found.out.total > 0);
    assert.ok(existsSync(join(indexDir, 'manifest.json')), 'find auto-builds the index');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('find: structured filters, ranked status weights, provenance', () => {
  const root = tmp();
  try {
    makeCorpus(root);
    const corpus = loadCorpus(root, { writeIndex: false });
    const all = searchDocs(corpus, { query: 'payments', limit: 10 });
    assert.ok(all.length > 0);
    assert.equal(all[0].kind, 'capability');
    assert.equal(all[0].status, 'active');
    assert.ok(all[0].score > all.find((r) => r.status === 'retired')?.score, 'active capability outranks retired');

    const changes = searchDocs(corpus, { query: 'payments', kind: 'change', limit: 10 });
    assert.ok(changes.length > 0 && changes.every((r) => r.kind === 'change'));
    const active = searchDocs(corpus, { query: 'payments', status: 'active', limit: 10 });
    assert.ok(active.length > 0 && active.every((r) => r.status === 'active'));
    const area = searchDocs(corpus, { query: 'payments', area: 'payments', limit: 10 });
    assert.ok(area.every((r) => r.path !== '.engineering/glossary.md'), 'area filters out docs without the area');

    const req = searchDocs(corpus, { query: 'REQ-PAY-001', limit: 10 });
    assert.ok(req.length > 0);
    assert.ok(req.some((r) => r.provenance.some((p) => p.field === 'requirements')), 'requirement ids get provenance');
    for (const r of req.slice(0, 3)) {
      assert.equal(typeof r.path, 'string');
      assert.ok(r.heading);
      assert.ok(r.line > 0);
      assert.ok(Array.isArray(r.includedBecause));
    }
    assert.equal(searchDocs(corpus, { query: 'payments', limit: 1 }).length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('context: per-stage exclusion, verify test map, budget and no-corpus', () => {
  const root = tmp();
  try {
    makeCorpus(root);
    const corpus = loadCorpus(root, { writeIndex: false });

    const build = buildContext(corpus, { itemId: 42, stage: 'build', budget: 4000 });
    const buildPaths = build.included.map((i) => i.path);
    assert.ok(buildPaths.includes('.engineering/specs/changes/42-retry-payment-captures.md'));
    assert.ok(buildPaths.includes('.engineering/specs/capabilities/payments.md'));
    assert.ok(buildPaths.includes('.engineering/adr/0001-snapshot-reader.md'));
    assert.ok(!buildPaths.includes('.engineering/specs/changes/43-saved-cards.md'), 'build excludes other change specs');
    assert.ok(build.omitted.some((o) => o.path === '.engineering/specs/changes/43-saved-cards.md' && /excludes other change specs/.test(o.reason)));
    assert.ok(build.usedBytes <= 4000);

    const verify = buildContext(corpus, { itemId: 42, stage: 'verify', budget: 4000 });
    const verifyContent = verify.included.map((i) => i.content).join('\n');
    assert.match(verifyContent, /REQ-PAY-001/);
    assert.match(verifyContent, /tests\/payments\.test\.mjs/);
    assert.match(verifyContent, /Retries are capped at three/);
    assert.ok(verify.included.some((i) => i.heading === 'Requirements and tests'));

    const intake = buildContext(corpus, { itemId: 42, stage: 'intake', budget: 4000 });
    assert.ok(intake.included.some((i) => /Which timeout/.test(i.content)));

    const spec = buildContext(corpus, { itemId: 42, stage: 'spec', budget: 4000 });
    assert.ok(spec.included.some((i) => i.path.endsWith('0001-snapshot-reader.md')));
    assert.ok(spec.included.some((i) => /Tokens are opaque|snapshot reader/.test(i.content)));

    const delivered = buildContext(corpus, { itemId: 42, stage: 'pr', budget: 4000 });
    const deliveredPaths = delivered.included.map((i) => i.path);
    assert.ok(deliveredPaths.includes('.engineering/specs/changes/42-retry-payment-captures.md'));
    assert.ok(deliveredPaths.some((p) => p.includes('/adr/')));

    const tiny = buildContext(corpus, { itemId: 42, stage: 'build', budget: 80 });
    assert.ok(tiny.usedBytes <= 80);
    assert.ok(tiny.included.some((i) => i.truncated));
    assert.ok(tiny.omitted.some((o) => /budget/.test(o.reason)));

    const emptyRoot = tmp();
    try {
      const empty = loadCorpus(emptyRoot, { writeIndex: false });
      const pack = buildContext(empty, { itemId: 42, stage: 'build' });
      assert.deepEqual(pack.included, []);
      assert.match(pack.reason, /no \.engineering corpus/);
    } finally {
      rmSync(emptyRoot, { recursive: true, force: true });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('context CLI: cache reuse, stage validation, auto index', () => {
  const root = tmp();
  const home = join(root, '.home');
  try {
    makeCorpus(root);
    const first = flow(root, ['context', '--item', '42', '--stage', 'build'], home);
    assert.equal(first.code, 0, first.err);
    assert.equal(first.out.cache.hit, false);
    assert.ok(existsSync(join(root, '.engineering', '.index', 'packs')));
    const second = flow(root, ['context', '--item', '42', '--stage', 'build'], home);
    assert.equal(second.code, 0, second.err);
    assert.equal(second.out.cache.hit, true);
    const bad = flow(root, ['context', '--item', '42', '--stage', 'nope'], home);
    assert.equal(bad.code, 1);
    assert.match(bad.err, /unknown context stage/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('lint: links, duplicate requirements, shipped-change and capability-update rules', () => {
  const root = tmp();
  try {
    makeCorpus(root);
    const corpus = loadCorpus(root, { writeIndex: false });
    const exists = (p) => existsSync(join(root, p));
    const clean = lintCorpus({ docs: corpus.docs, changedFiles: null, exists });
    assert.equal(clean.ok, true, JSON.stringify(clean.errors, null, 2));

    const hyphenated = parseDoc('.engineering/specs/capabilities/checkout-ui.md', `---
kind: capability
id: checkout-ui
title: Checkout UI
status: active
area: [checkout-ui]
owner: team-checkout
last_verified: 2026-12-01
requirements: [REQ-CHECKOUT-UI-001]
---
# Checkout UI
`);
    const hyphenLint = lintCorpus({ docs: [hyphenated], changedFiles: null, exists });
    assert.equal(hyphenLint.ok, true, JSON.stringify(hyphenLint.errors, null, 2));
    assert.ok(!hyphenLint.warnings.some((w) => w.rule === 'requirement-format'), JSON.stringify(hyphenLint.warnings));

    const withChanged = lintCorpus({
      docs: corpus.docs,
      changedFiles: ['.engineering/specs/changes/43-saved-cards.md'],
      exists,
    });
    assert.equal(withChanged.ok, false);
    assert.ok(withChanged.errors.some((e) => e.rule === 'capability-update'));

    const withCapability = lintCorpus({
      docs: corpus.docs,
      changedFiles: ['.engineering/specs/changes/43-saved-cards.md', '.engineering/specs/capabilities/payments.md'],
      exists,
    });
    assert.equal(withCapability.ok, true, JSON.stringify(withCapability.errors, null, 2));

    const internal = parseDoc('.engineering/specs/changes/44-internal.md', CHANGE_43.replace('id: 43', 'id: 44').replace('tags: []', 'tags: [internal]'));
    const internalLint = lintCorpus({ docs: [...corpus.docs, internal], changedFiles: ['.engineering/specs/changes/44-internal.md'], exists });
    assert.equal(internalLint.ok, true, JSON.stringify(internalLint.errors, null, 2));

    const brokenChange = parseDoc('.engineering/specs/changes/45-broken.md', `---
kind: change
id: 45
title: Broken
status: shipped
work_item: 45
area: [payments]
risk: high
requirements: []
new_requirements: []
decisions: [../adr/9999-missing.md]
symbols: []
tests: []
supersedes: []
superseded_by: []
tags: []
---

# Broken

## Acceptance criteria

TODO: write this.

## Decisions

None.
`);
    const broken = lintCorpus({ docs: [...corpus.docs, brokenChange], changedFiles: null, exists });
    const rules = broken.errors.map((e) => e.rule);
    assert.ok(rules.includes('link'));
    assert.ok(rules.includes('shipped-change'));
    assert.ok(broken.errors.some((e) => /does not resolve/.test(e.message)));
    assert.ok(broken.errors.some((e) => /TODO/.test(e.message)));

    const cap2 = parseDoc('.engineering/specs/capabilities/other.md', CAP_PAY.replace('id: payments', 'id: other').replace('Payments capability', 'Other capability'));
    const dup = lintCorpus({ docs: [...corpus.docs, cap2], changedFiles: null, exists });
    assert.ok(dup.errors.some((e) => e.rule === 'duplicate-requirement'));

    const missingOwner = parseDoc('.engineering/specs/capabilities/no-owner.md', CAP_PAY.replace('id: payments', 'id: no-owner').replace('owner: team-payments\n', ''));
    const capLint = lintCorpus({ docs: [...corpus.docs, missingOwner], changedFiles: null, exists });
    assert.ok(capLint.errors.some((e) => e.rule === 'capability' && /owner/.test(e.message)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('lint CLI: valid corpus passes, broken corpus exits 1, absent corpus is harmless', () => {
  const root = tmp();
  const home = join(root, '.home');
  try {
    makeCorpus(root);
    const ok = flow(root, ['spec', 'lint', '--root', root], home);
    assert.equal(ok.code, 0, ok.err);
    assert.equal(ok.out.ok, true);
    assert.deepEqual(ok.out.errors, []);

    put(root, '.engineering/specs/changes/44-broken.md', `---
kind: change
id: 44
title: Broken
status: shipped
work_item: 44
area: [payments]
risk: high
requirements: []
new_requirements: []
decisions: []
symbols: []
tests: []
supersedes: []
superseded_by: []
tags: []
---

# Broken

## Acceptance criteria

- It works.
`);
    const bad = flow(root, ['lint', '--root', root], home);
    assert.equal(bad.code, 1);
    assert.equal(bad.out.ok, false);
    assert.ok(bad.out.errors.some((e) => e.rule === 'shipped-change'));

    const list = join(root, 'changed.txt');
    writeFileSync(list, '.engineering/specs/changes/44-broken.md\n');
    const changed = flow(root, ['spec', 'lint', '--root', root, '--changed-files', list], home);
    assert.equal(changed.code, 1);
    assert.ok(changed.out.errors.some((e) => e.rule === 'capability-update'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }

  const absent = tmp();
  try {
    const r = flow(absent, ['spec', 'lint'], join(absent, '.home'));
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(r.out, { ok: true, errors: [], warnings: [] });
  } finally {
    rmSync(absent, { recursive: true, force: true });
  }
});

test('promote: dry run, note gate, write, ADR draft and immutability', () => {
  const root = tmp('ef-promote-');
  const home = join(root, '.home');
  try {
    assert.equal(spawnSync('git', ['init', '-b', 'main'], { cwd: root, encoding: 'utf8' }).status, 0);
    const item = join(home, basename(root), 'items', '42');
    mkdirSync(item, { recursive: true });
    writeFileSync(join(item, 'state.json'), JSON.stringify(newState({ id: 42, type: 'Bug', title: 'Retry payment captures', url: 'u', now: T0 })));
    writeFileSync(join(item, 'journal.md'), '# Storyline\n'
      + journalEntry({ now: T0, stage: 'spec', kind: 'decision', text: 'Use the snapshot reader.\n\n- idempotent\n- no schema change' })
      + journalEntry({ now: T0, stage: 'build', kind: 'decision', text: 'Cap retries at three.' })
      + journalEntry({ now: T0, stage: 'build', kind: 'note', text: 'Implemented.' }));
    writeFileSync(join(item, 'spec.md'), [
      '# Retry payment captures', '',
      '## Problem', '', 'Captures fail on timeouts.', '',
      '## Change', '', 'Retry through the snapshot reader.', '',
      '## Acceptance criteria', '', '- Retries are capped at three.', '- No duplicate charge.', '',
      '## Verification', '', 'Run the payment tests.', '',
    ].join('\n'));

    const dry = flow(root, ['promote', '42'], home);
    assert.equal(dry.code, 0, dry.err);
    assert.equal(dry.out.dryRun, true);
    assert.equal(dry.out.files.length, 1);
    assert.equal(dry.out.files[0].path, '.engineering/specs/changes/42-retry-payment-captures.md');
    assert.match(dry.out.files[0].content, /kind: change/);
    assert.match(dry.out.files[0].content, /Use the snapshot reader/);
    assert.match(dry.out.files[0].content, /Retries are capped at three/);
    assert.ok(!existsSync(join(root, dry.out.files[0].path)), 'dry run writes nothing');

    const noNote = flow(root, ['promote', '42', '--write'], home);
    assert.equal(noNote.code, 1);
    assert.match(noNote.err, /--note/);

    const written = flow(root, ['promote', '42', '--write', '--note', 'Yes, the decisions are mine.'], home);
    assert.equal(written.code, 0, written.err);
    assert.equal(written.out.dryRun, false);
    assert.ok(existsSync(join(root, written.out.changeSpec)));
    const state = JSON.parse(readFileSync(join(item, 'state.json'), 'utf8'));
    assert.equal(state.promoted.changeSpec, written.out.changeSpec);
    assert.match(readFileSync(join(item, 'journal.md'), 'utf8'), /Promoted the storyline decisions/);

    const adr = flow(root, ['promote', '42', '--adr', 'use-snapshots', '--write', '--note', 'Record the decision.'], home);
    assert.equal(adr.code, 0, adr.err);
    assert.equal(adr.out.adr, '.engineering/adr/0001-use-snapshots.md');
    assert.ok(existsSync(join(root, adr.out.adr)));
    assert.match(readFileSync(join(root, written.out.changeSpec), 'utf8'), /\.\.\/\.\.\/adr\/0001-use-snapshots\.md/);

    // A shipped change spec is immutable: a different promotion must refuse.
    const changeFile = join(root, written.out.changeSpec);
    const shipped = readFileSync(changeFile, 'utf8').replace('status: draft', 'status: shipped').replace(/title: .*/, 'title: Old title');
    writeFileSync(changeFile, shipped);
    const refused = flow(root, ['promote', '42', '--write', '--note', 'Try again.'], home);
    assert.equal(refused.code, 1);
    assert.match(refused.err, /immutable|already exists/);

    const missing = flow(root, ['promote', '999'], home);
    assert.equal(missing.code, 1);
    assert.match(missing.err, /no local record/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('serve: read-only routes, search, item detail, drift and path guard', async () => {
  const root = tmp('ef-serve-');
  const home = join(root, '.home');
  let started;
  try {
    makeCorpus(root);
    put(root, '.engineering/policy.json', '{ "gate": "manual" }\n');
    put(root, 'src/payments.mjs', 'export const paymentReader = () => 1;\n');
    const item = join(home, basename(root), 'items', '42');
    mkdirSync(item, { recursive: true });
    writeFileSync(join(item, 'state.json'), JSON.stringify({ ...newState({ id: 42, type: 'Bug', title: 'Retry payment captures', url: 'u', now: T0 }), stage: 'build', pr: null }));
    writeFileSync(join(item, 'journal.md'), '# Storyline\n' + journalEntry({ now: T0, stage: 'build', kind: 'note', text: 'Working.' }));

    started = await startServer({ root, port: 0, home });
    const get = async (path, options) => {
      const res = await fetch(`${started.url}${path}`, options);
      const text = await res.text();
      const type = res.headers.get('content-type') ?? '';
      const json = text && type.includes('application/json') ? JSON.parse(text) : null;
      return { status: res.status, type, text, json };
    };

    const health = await get('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.readOnly, true);
    assert.equal(health.json.corpus.exists, true);
    assert.ok(health.json.corpus.docs >= 5);

    const items = await get('/api/items');
    assert.equal(items.status, 200);
    assert.equal(items.json.items.length, 1);
    assert.equal(items.json.items[0].stage, 'build');
    assert.match(items.json.items[0].next, /implement/);

    const detail = await get('/api/items/42');
    assert.equal(detail.status, 200);
    assert.equal(detail.json.record.id, 42);
    assert.equal(detail.json.files['state.json'].exists, true);
    assert.equal(detail.json.journalTail.length, 1);
    assert.equal(detail.json.changeSpec.kind, 'change');

    const search = await get('/api/specs?q=payments');
    assert.equal(search.status, 200);
    assert.ok(search.json.total > 0);
    assert.ok(search.json.results[0].provenance);

    const one = await get('/api/specs/change/42');
    assert.equal(one.status, 200);
    assert.equal(one.json.kind, 'change');
    const doc = await get(`/api/doc?path=${encodeURIComponent('.engineering/specs/changes/42-retry-payment-captures.md')}`);
    assert.equal(doc.status, 200);
    assert.equal(doc.json.id, 42);

    const caps = await get('/api/capabilities');
    assert.equal(caps.status, 200);
    assert.ok(caps.json.capabilities.length > 0);
    assert.ok(caps.json.capabilities.some((c) => c.drift.some((d) => d.rule === 'missing-symbol' && d.value === 'retryPolicy')));

    const policy = await get('/api/policy');
    assert.equal(policy.status, 200);
    assert.deepEqual(policy.json, { gate: 'manual' });

    const page = await get('/');
    assert.equal(page.status, 200);
    assert.match(page.type, /text\/html/);
    assert.match(page.text, /engineeringflow/);
    assert.match(page.text, /\/api\/specs/);

    const post = await get('/api/items', { method: 'POST' });
    assert.equal(post.status, 405);
    const head = await get('/api/health', { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.text, '');

    const traversal = await get('/api/doc?path=../../etc/passwd');
    assert.equal(traversal.status, 400);
    const absolute = await get(`/api/doc?path=${encodeURIComponent('C:/Windows/win.ini')}`);
    assert.equal(absolute.status, 400);
    const indexFile = await get(`/api/doc?path=${encodeURIComponent('.engineering/.index/manifest.json')}`);
    assert.equal(indexFile.status, 400);
    const missing = await get('/api/specs/change/999');
    assert.equal(missing.status, 404);
  } finally {
    if (started) await started.close();
    rmSync(root, { recursive: true, force: true });
  }
});
