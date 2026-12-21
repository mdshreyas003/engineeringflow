// node --test .claude/plugins/engineeringflow/tests/
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  STAGES, approve, fillTemplate, journalEntry, move, newState, nextStage, parseDuration, parseJournal, planClean, slugify,
  uiContractRows, uiGate, uiResultFailures,
} from '../tools/flow/flowlib.mjs';

const FLOW = join(dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'flow', 'flow.mjs');
const T0 = '2026-12-01T10:00:00Z';

test('stages run in order and stop at merged', () => {
  assert.deepEqual(STAGES.slice(0, 3), ['intake', 'spec', 'build']);
  assert.equal(nextStage('verify'), 'pr');
  assert.equal(nextStage('review'), 'merged');
  assert.throws(() => nextStage('merged'), /close/);
  assert.throws(() => nextStage('nope'), /unknown stage/);
});

test('approve records the approval and moves on; move records the reason', () => {
  const s0 = newState({ id: 7, type: 'User Story', title: 'T', url: 'u', now: T0 });
  const s1 = approve(s0, { note: 'looks right', now: '2026-12-01T11:00:00Z' });
  assert.equal(s1.stage, 'spec');
  assert.deepEqual(s1.approvals, [{ stage: 'intake', at: '2026-12-01T11:00:00Z', note: 'looks right' }]);
  const s2 = move(s1, { to: 'build', reason: 'review asked for a change', now: '2026-12-01T12:00:00Z' });
  assert.deepEqual(s2.moves[0], { from: 'spec', to: 'build', at: '2026-12-01T12:00:00Z', reason: 'review asked for a change' });
  assert.equal(s0.stage, 'intake', 'state is not mutated');
});

test('journal entries round-trip', () => {
  const md = '# Storyline\n'
    + journalEntry({ now: T0, stage: 'spec', kind: 'decision', text: 'Use the snapshot API.\n\n- PD id\n- machine id' })
    + journalEntry({ now: '2026-12-02T09:00:00Z', stage: 'build', text: 'Added the reader.' });
  assert.deepEqual(parseJournal(md), [
    { at: T0, stage: 'spec', kind: 'decision', text: 'Use the snapshot API.\n\n- PD id\n- machine id' },
    { at: '2026-12-02T09:00:00Z', stage: 'build', kind: 'note', text: 'Added the reader.' },
  ]);
  assert.throws(() => journalEntry({ now: T0, stage: 'spec', text: '  ' }), /empty/);
});

test('slugify, durations, templates', () => {
  assert.equal(slugify('Transfer of related CLPS data along with MCS'), 'transfer-of-related-clps-data-along-with');
  assert.equal(slugify('Über-Größe: 50% off!'), 'uber-grosse-50-off');
  assert.equal(parseDuration('30d'), 30 * 86400e3);
  assert.equal(parseDuration('2w'), 14 * 86400e3);
  assert.throws(() => parseDuration('soon'), /duration/);
  assert.equal(fillTemplate('-w /ws/{worktreeRel} {missing}', { worktreeRel: '.worktrees/1-a' }), '-w /ws/.worktrees/1-a {missing}');
});

test('planClean closes merged, lists stale, purges old archives', () => {
  const plan = planClean({
    now: '2026-12-31T00:00:00Z',
    olderThanMs: parseDuration('30d'),
    items: [
      { id: 1, stage: 'merged', updatedAt: '2026-12-30T00:00:00Z' },
      { id: 2, stage: 'build', updatedAt: '2026-10-01T00:00:00Z' },
      { id: 3, stage: 'review', updatedAt: '2026-12-29T00:00:00Z' },
    ],
    archives: [{ name: '9-2026-10-01', archivedAt: '2026-10-01T00:00:00Z' }, { name: '8-2026-12-20', archivedAt: '2026-12-20T00:00:00Z' }],
  });
  assert.deepEqual(plan.close, [1]);
  assert.deepEqual(plan.stale.map((s) => s.id), [2]);
  assert.deepEqual(plan.purge, ['9-2026-10-01']);
});

// ---------- end to end, against a throwaway repo with a bare "origin" ----------

function sh(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `${cmd} ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

test('flow: approve, log, worktree, close across a real git repo', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'engineeringflow-'));
  try {
    const origin = join(tmp, 'origin.git');
    const repo = join(tmp, 'Repo');
    const home = join(tmp, 'home');
    sh('git', ['init', '--bare', '-b', 'main', origin], tmp);
    sh('git', ['init', '-b', 'main', repo], tmp);
    sh('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '--allow-empty', '-m', 'init'], repo);
    sh('git', ['remote', 'add', 'origin', origin], repo);
    sh('git', ['push', 'origin', 'main'], repo);
    mkdirSync(join(repo, '.claude'));
    writeFileSync(join(repo, '.claude', 'engineeringflow.json'), JSON.stringify({ copyIntoWorktree: ['.claude/extra.txt'] }));
    writeFileSync(join(repo, '.claude', 'extra.txt'), 'copied');

    const flow = (...args) => {
      const r = spawnSync(process.execPath, [FLOW, ...args], { cwd: repo, encoding: 'utf8', env: { ...process.env, ENGINEERINGFLOW_HOME: home } });
      return { code: r.status, out: r.stdout ? JSON.parse(r.stdout) : null, err: r.stderr };
    };

    // Seed a record as "start" would (start itself needs Azure DevOps).
    const dir = join(home, 'Repo', 'items', '42');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'state.json'), JSON.stringify(newState({ id: 42, type: 'Bug', title: 'Fix the axis chart', url: 'u', now: T0 })));
    writeFileSync(join(dir, 'journal.md'), '# Storyline\n');

    assert.equal(flow('approve', '42', '--note', 'understood').out.stage, 'spec');
    assert.equal(flow('log', '42', '--text', 'Chose the cached reader.', '--kind', 'decision').code, 0);
    assert.match(flow('log', '42', '--text', 'x', '--kind', 'bogus').err, /--kind/);

    const wt = flow('worktree', '42').out;
    assert.equal(wt.branch, 'wi/42-fix-the-axis-chart');
    assert.ok(existsSync(join(wt.worktree, '.git')));
    assert.equal(readFileSync(join(wt.worktree, '.claude', 'extra.txt'), 'utf8'), 'copied');
    assert.equal(flow('worktree', '42').out.created, false, 'second call reuses it');

    // Works from inside the worktree too: state is central, not per checkout.
    const fromWt = spawnSync(process.execPath, [FLOW, 'status'], { cwd: wt.worktree, encoding: 'utf8', env: { ...process.env, ENGINEERINGFLOW_HOME: home } });
    assert.equal(JSON.parse(fromWt.stdout).items[0].stage, 'spec');

    const shown = flow('show', '42').out;
    assert.deepEqual(shown.journalTail.map((e) => e.kind), ['approval', 'decision', 'note']);

    assert.match(flow('close', '42').err, /not merged/);
    assert.equal(flow('move', '42', 'merged', '--reason', 'test').out.stage, 'merged');
    const dryRun = flow('close', '42');
    assert.equal(dryRun.code, 0, dryRun.err);
    const dry = dryRun.out;
    assert.equal(dry.dryRun, true);
    assert.ok(existsSync(wt.worktree), 'dry run touches nothing');

    const closed = flow('close', '42', '--yes').out;
    assert.equal(closed.closed, true);
    assert.ok(!existsSync(wt.worktree), 'worktree removed');
    assert.ok(!existsSync(dir), 'record moved to the archive');
    assert.equal(flow('status').out.items.length, 0);
    assert.equal(flow('clean').out.dryRun, true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------- UI gates ----------

const CONTRACT = '# UI contract\n\n| Id | Element | Rule | Tags |\n|---|---|---|---|\n| UI-1 | Upload button | UI.md: toolbar action | |\n| UI-2 | Empty state | new pattern: none fits | visual |\n';

test('uiContractRows reads UI-<n> rows and ignores placeholders', () => {
  assert.deepEqual(uiContractRows(CONTRACT), ['UI-1', 'UI-2']);
  assert.deepEqual(uiContractRows('| UI-5 `visual` | id cell with a tag |'), ['UI-5']);
  assert.deepEqual(uiContractRows('| UI-3 | a |\n| UI-3 | again |\n|  UI-12  | b |'), ['UI-3', 'UI-12']);
  assert.deepEqual(uiContractRows('| UI-<n> | template row |\nSee UI-4 in prose.'), []);
});

test('uiResultFailures: passing rows pass; failures, empty results and console errors do not', () => {
  assert.deepEqual(uiResultFailures({ rows: [{ id: 'UI-1', status: 'pass' }, { id: 'UI-2', ok: true }] }), []);
  assert.match(uiResultFailures({ rows: [{ id: 'UI-1', status: 'fail', error: 'no button' }] })[0], /UI-1: fail \(no button\)/);
  assert.match(uiResultFailures({ rows: [] })[0], /no rows/);
  assert.match(uiResultFailures({ rows: [{ id: 'UI-1', status: 'pass' }], consoleErrors: ['boom'] })[0], /console/);
  assert.match(uiResultFailures({ results: [{ id: 'UI-1', pass: false }] })[0], /UI-1/);
  assert.match(uiResultFailures([])[0], /not a JSON object/);
});

test('uiGate: only UI items are gated, at spec and verify', () => {
  const at = (stage, ui = true) => ({ ...newState({ id: 1, type: 'Bug', title: 'T', url: 'u', now: T0 }), stage, ui });
  const pass = { rows: [{ id: 'UI-1', status: 'pass' }] };
  assert.equal(uiGate(at('spec', false)), null, 'non-UI item is not gated');
  assert.match(uiGate(at('spec')), /ui-contract\.md/);
  assert.match(uiGate(at('spec'), { contract: '| UI-<n> | x |' }), /no UI-<n> rows/);
  assert.equal(uiGate(at('spec'), { contract: CONTRACT }), null);
  assert.equal(uiGate(at('build')), null, 'build is not gated');
  assert.match(uiGate(at('verify')), /no ui\/result\.json/);
  assert.match(uiGate(at('verify'), { result: { parseError: 'bad' } }), /unreadable/);
  assert.match(uiGate(at('verify'), { result: { rows: [{ id: 'UI-1', status: 'fail' }] } }), /failures: UI-1/);
  assert.equal(uiGate(at('verify'), { result: pass }), null);
  assert.equal(uiGate(at('verify'), { acceptGap: 'German copy pending translation' }), null);
  assert.match(uiGate(at('verify'), { acceptGap: '  ' }), /needs a reason/);
  assert.match(uiGate(at('spec'), { contract: CONTRACT, acceptGap: 'x' }), /only applies when leaving verify/);
});

test('flow: set --ui and the approve gates refuse and allow', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'engineeringflow-ui-'));
  try {
    const repo = join(tmp, 'Repo');
    const home = join(tmp, 'home');
    sh('git', ['init', '-b', 'main', repo], tmp);
    const flow = (...args) => {
      const r = spawnSync(process.execPath, [FLOW, ...args], { cwd: repo, encoding: 'utf8', env: { ...process.env, ENGINEERINGFLOW_HOME: home } });
      return { code: r.status, out: r.stdout ? JSON.parse(r.stdout) : null, err: r.stderr };
    };
    const dir = join(home, 'Repo', 'items', '7');
    mkdirSync(join(dir, 'ui'), { recursive: true });
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ ...newState({ id: 7, type: 'User Story', title: 'Upload AST', url: 'u', now: T0 }), stage: 'spec' }));
    writeFileSync(join(dir, 'journal.md'), '# Storyline\n');

    assert.match(flow('set', '7', '--ui', 'yes').err, /--ui expects true or false/);
    assert.equal(flow('set', '7', '--ui', 'true').out.ui, true);
    assert.equal(flow('show', '7').out.files.uiContract.exists, false);

    // spec: refused without a contract, and with a contract without rows; allowed with one.
    const noContract = flow('approve', '7', '--note', 'ok');
    assert.equal(noContract.code, 1);
    assert.match(noContract.err, /cannot approve spec: .*ui-contract\.md/);
    writeFileSync(join(dir, 'ui-contract.md'), '| UI-<n> | template |\n');
    assert.match(flow('approve', '7').err, /no UI-<n> rows/);
    writeFileSync(join(dir, 'ui-contract.md'), CONTRACT);
    assert.equal(flow('approve', '7', '--note', 'contract and mock approved').out.stage, 'build');
    assert.equal(flow('approve', '7').out.stage, 'verify');

    // verify: refused without a result and with a failure; allowed when it passes.
    assert.match(flow('approve', '7').err, /no ui\/result\.json/);
    writeFileSync(join(dir, 'ui', 'result.json'), JSON.stringify({ rows: [{ id: 'UI-1', status: 'fail' }] }));
    assert.match(flow('approve', '7').err, /failures: UI-1/);
    writeFileSync(join(dir, 'ui', 'result.json'), '{not json');
    assert.match(flow('approve', '7').err, /unreadable/);
    writeFileSync(join(dir, 'ui', 'result.json'), JSON.stringify({ rows: [{ id: 'UI-1', status: 'pass' }] }));
    assert.equal(flow('approve', '7', '--note', 'checked by hand').out.stage, 'pr');

    // --accept-gap lets a failing verify through and is logged as a decision.
    assert.equal(flow('move', '7', 'verify', '--reason', 'retest').code, 0);
    writeFileSync(join(dir, 'ui', 'result.json'), JSON.stringify({ rows: [{ id: 'UI-1', status: 'fail' }] }));
    assert.equal(flow('approve', '7', '--accept-gap', 'x').out.stage, 'pr');
    const journalMd = readFileSync(join(dir, 'journal.md'), 'utf8');
    assert.match(journalMd, /verify · decision\n\nAccepted a known UI gap to leave verify: x/);
    assert.match(flow('approve', '7', '--accept-gap', 'y').err, /only applies when leaving verify/, 'not at pr');

    // A non-UI item is not gated.
    assert.equal(flow('set', '7', '--ui', 'false').out.ui, false);
    assert.equal(flow('move', '7', 'verify', '--reason', 'retest').code, 0);
    rmSync(join(dir, 'ui', 'result.json'));
    assert.equal(flow('approve', '7').out.stage, 'pr');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
