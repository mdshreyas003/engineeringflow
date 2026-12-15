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
