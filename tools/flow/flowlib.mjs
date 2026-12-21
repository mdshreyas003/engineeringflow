// Pure helpers for flow.mjs: no network, no git, no file system. Tested by tests/flow.test.mjs.

// The lifecycle of one work item on a developer's machine. Every stage ends with the developer's approval.
export const STAGES = ['intake', 'spec', 'build', 'verify', 'pr', 'review', 'merged', 'closed'];

export const STAGE_INFO = {
  intake: 'read the work item and agree on what it asks',
  spec: 'write the technical spec and plan the Tasks locally; approval publishes them',
  build: 'implement test-first in the work item\'s worktree; nothing is pushed',
  verify: 'the developer runs the app and tests by hand; optional independent review and UI test',
  pr: 'draft the PR description from the storyline; approval pushes and raises the PR',
  review: 'answer review comments, change code or spec; each push is approved first',
  merged: 'the PR is merged; close the work item locally',
  closed: 'archived locally',
};

export const DEFAULT_CONFIG = {
  baseBranch: 'main',
  branchPrefix: 'wi/',
  worktreeDir: '.worktrees',
  copyIntoWorktree: [],
  verify: null, // { command: "...", cwd?: "..." } with {worktree}, {worktreeRel}, {repo} placeholders
};

export function nextStage(stage) {
  const i = STAGES.indexOf(stage);
  if (i < 0) throw new Error(`unknown stage "${stage}"; stages: ${STAGES.join(', ')}`);
  if (i >= STAGES.indexOf('merged')) throw new Error(`"${stage}" has no next stage to approve; use "close"`);
  return STAGES[i + 1];
}

export function checkStage(stage) {
  if (!STAGES.includes(stage)) throw new Error(`unknown stage "${stage}"; stages: ${STAGES.join(', ')}`);
  return stage;
}

export function slugify(text, max = 40) {
  const s = String(text ?? '').replace(/ß/g, 'ss').normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (s.length <= max) return s;
  const cut = s.slice(0, max + 1);
  // Keep whole words: cut at the last '-' within the limit.
  return cut.endsWith('-') ? cut.slice(0, -1) : cut.slice(0, max).replace(/-[^-]*$/, '') || s.slice(0, max);
}

// "30d", "12h", "2w" -> milliseconds
export function parseDuration(text) {
  const m = String(text ?? '').trim().match(/^(\d+)\s*([hdw])$/i);
  if (!m) throw new Error(`expected a duration like 30d, 12h or 2w, got "${text}"`);
  return Number(m[1]) * { h: 3600e3, d: 86400e3, w: 7 * 86400e3 }[m[2].toLowerCase()];
}

export function newState({ id, type, title, url, now }) {
  return {
    id, type, title, url, stage: 'intake',
    createdAt: now, updatedAt: now,
    branch: null, worktree: null, specTask: null, tasks: [], pr: null, ui: false,
    approvals: [], moves: [],
  };
}

// Approve the current stage: record who/when/why and move to the next one.
export function approve(state, { note, now }) {
  const to = nextStage(state.stage);
  return {
    ...state,
    stage: to,
    updatedAt: now,
    approvals: [...state.approvals, { stage: state.stage, at: now, note: note ?? null }],
  };
}

// Move to any stage without an approval (e.g. back from review to build), with a reason.
export function move(state, { to, reason, now }) {
  checkStage(to);
  return { ...state, stage: to, updatedAt: now, moves: [...state.moves, { from: state.stage, to, at: now, reason: reason ?? null }] };
}

export function journalEntry({ now, stage, kind = 'note', text }) {
  const body = String(text ?? '').trim();
  if (!body) throw new Error('empty journal entry');
  return `\n## ${now} · ${stage} · ${kind}\n\n${body}\n`;
}

// Parse journal.md back into entries.
export function parseJournal(md) {
  const out = [];
  const parts = String(md ?? '').replace(/\r\n?/g, '\n').split(/^## (\S+) · (\S+) · (\S+)[ \t]*$/m);
  // split with groups: [preamble, at, stage, kind, body, at, stage, kind, body, ...]
  for (let i = 1; i + 3 < parts.length + 1; i += 4) {
    out.push({ at: parts[i], stage: parts[i + 1], kind: parts[i + 2], text: (parts[i + 3] ?? '').trim() });
  }
  return out;
}

export function fillTemplate(template, values) {
  return template.replace(/\{(\w+)\}/g, (all, key) => (key in values ? values[key] : all));
}

// What `clean` would do. items: [{ id, stage, updatedAt }], archives: [{ name, archivedAt }].
export function planClean({ items, archives, now, olderThanMs }) {
  const nowMs = Date.parse(now);
  return {
    close: items.filter((i) => i.stage === 'merged').map((i) => i.id),
    stale: items.filter((i) => !['merged', 'closed'].includes(i.stage) && nowMs - Date.parse(i.updatedAt) > olderThanMs)
      .map((i) => ({ id: i.id, stage: i.stage, updatedAt: i.updatedAt })),
    purge: archives.filter((a) => nowMs - Date.parse(a.archivedAt) > olderThanMs).map((a) => a.name),
  };
}

// ---------- UI gates ----------
// An item with `ui: true` (it touches .razor) must have an approved UI contract to leave spec, and a passing
// journey result to leave verify.

// Ids of the contract's rows: table rows whose first cell is `UI-<n>`. Placeholders like `UI-<n>` don't count.
export function uiContractRows(md) {
  const ids = [...String(md ?? '').matchAll(/^\|\s*(UI-\d+)\b[^|<]*\|/gm)].map((m) => m[1]);
  return [...new Set(ids)];
}

// Failures in a journey result (items/<id>/ui/result.json, written by the product repo's ui/run.cjs).
// Rows are `rows` (or `results`), each with `status` "pass"/"fail" or a boolean `ok`/`pass`.
// No rows, a row that did not pass, `ok: false`, `failed > 0` or console errors all count as failures.
export function uiResultFailures(result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return ['result is not a JSON object'];
  const rows = Array.isArray(result.rows) ? result.rows : Array.isArray(result.results) ? result.results : [];
  const out = [];
  if (!rows.length) out.push('no rows were run');
  for (const r of rows) {
    const status = String(r?.status ?? '').toLowerCase();
    const passed = status ? ['pass', 'passed', 'ok'].includes(status) : r?.ok === true || r?.pass === true;
    if (!passed) out.push(`${r?.id ?? '(row without id)'}: ${status || 'not passed'}${r?.error ? ` (${r.error})` : ''}`);
  }
  if (result.ok === false && !out.length) out.push('result says ok: false');
  if (Number(result.failed) > 0 && !out.length) out.push(`${result.failed} failed`);
  const errors = result.consoleErrors ?? result.errors;
  if (Array.isArray(errors) && errors.length) out.push(`${errors.length} console/page error(s)`);
  return out;
}

// Why the current stage of a UI item may not be approved, or null. contract: text or null; result: parsed
// JSON, null when missing, or { parseError } when unreadable. acceptGap lets verify through with a known gap.
export function uiGate(state, { contract = null, result = null, acceptGap } = {}) {
  if (acceptGap !== undefined && state.stage !== 'verify') return '--accept-gap only applies when leaving verify';
  if (acceptGap !== undefined && !String(acceptGap).trim()) return '--accept-gap needs a reason';
  if (!state.ui) return null;
  if (state.stage === 'spec') {
    if (contract === null) return 'UI item: write ui-contract.md (templates/ui-contract.md) and get it approved with the mock before leaving spec';
    if (!uiContractRows(contract).length) return 'UI item: ui-contract.md has no UI-<n> rows';
  }
  if (state.stage === 'verify' && acceptGap === undefined) {
    if (result === null) return 'UI item: no ui/result.json; run ui/run.cjs <id>, or pass --accept-gap "<reason>"';
    if (result.parseError) return `UI item: ui/result.json is unreadable (${result.parseError}); rerun ui/run.cjs <id>`;
    const failures = uiResultFailures(result);
    if (failures.length) return `UI item: ui/result.json has failures: ${failures.join('; ')}. Fix them, or pass --accept-gap "<reason>"`;
  }
  return null;
}
