// The command line without a board, and as a program of its own.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { FLOW, LEVELS, SPEC, place, run } from '../test-support/place.mjs';

test('without a board: from the story to done, and nothing is sent', async () => {
  const { flow, refused, git } = place();
  assert.match(await flow('status'), /Ask the developer for the story first/);
  await flow('start --title "Hide closed orders"', 'As a planner I want to see open orders.');
  await refused('stage plan', /not agreed yet: concepts/);
  await flow('aspects concepts=known domain=research behaviour=agree ui=known architecture=none');
  await refused('settle domain', /explain it in their own words/);
  await flow('settle domain --explained "closed means invoiced"');
  await refused('stage plan', /behaviour/);
  await flow('settle behaviour');
  await flow('write agreement', SPEC);
  await refused('stage build --anyway x', /unknown option/);
  await flow('stage plan');
  await refused('stage build', /no ticket covers B-1, UI-1/);
  await flow('ticket add --title Filter --covers B-1', '**Delivers:** the filter');
  await flow('ticket add --title Empty --covers UI-1 --after T1', '**Delivers:** the empty text');
  git('switch', '-qc', 'wi/1-orders');
  await flow('stage build');
  await refused('ticket T2 --state doing', /waits for T1/);
  await flow('ticket T1 --state doing');
  await flow('ticket T1 --state done');
  await flow('ticket T2 --state doing');
  await flow('ticket T2 --state done');
  await flow('stage deliver');
  await refused('stage done', /no valid result for B-1/);
  await flow('result B-1 pass --how "OrderTests"');
  await flow('result UI-1 pass --how "tried by hand"');
  await flow('write pr', '## What and why\nPlanners see open orders.');
  assert.match(await flow('read pr'), /\| B-1 \| Given a closed order.* \| pass \| OrderTests \|/);
  await refused('publish', /kept only here/);
  assert.match(await flow('stage done'), /Stage: done/);
  await refused('write agreement', /a later defect is a new work item/, SPEC);
});

test('messages never show where the workspace is', async () => {
  const { refused, dir, flow } = place();
  const err = await refused('status 77', /no record of work item 77/);
  assert.ok(!err.includes(dir));
  assert.ok(!(await flow('start --title x', 'y')).includes(dir));
});

test('a text in another encoding is read correctly or refused, never stored damaged', async () => {
  const { flow, refused, dir } = place();
  const file = join(dir, 'story.txt');
  writeFileSync(file, Buffer.from('\ufeffFür Müller: 40 €', 'utf16le')); // what Out-File writes in Windows PowerShell
  await flow(`start --title x --file "${file}"`);
  assert.equal(await flow('read story'), 'Für Müller: 40 €');
  writeFileSync(file, Buffer.from('Für Müller', 'latin1'));
  await refused(`write story --file "${file}"`, /not UTF-8/);
  assert.equal(await flow('read story'), 'Für Müller: 40 €');
});

test('a second item on the branch of the first is named, and a ticket is read with what it covers', async () => {
  const { flow, refused, git } = place();
  await flow('start --title First', 'a');
  await flow(LEVELS);
  await flow('write agreement', SPEC);
  await flow('stage plan');
  await flow('ticket add --title Filter --covers B-1,UI-1', '**Delivers:** the filter');
  assert.match(await flow('read T1'), /# Filter[\s\S]*\*\*Covers:\*\* B-1, UI-1/);
  await flow('stage build');
  git('switch', '-qc', 'wi/1-first');
  assert.match(await flow('start --title Second', 'b'), /This branch belongs to work item 1\. Name 2 in every command/);
  await refused('cancel --because "not wanted"', /belongs to 1 .*last one named here was 2/);
  await flow('cancel 2 --because "not wanted"');
  assert.match(await flow('status'), /Work item 1: First/);
});

test('a shared branch such as develop never becomes the branch of a work item', async () => {
  const { flow, refused, git } = place();
  git('switch', '-qc', 'develop');
  git('push', '-q', '-u', 'origin', 'develop');
  await flow('start --title First', 'a');
  await flow(LEVELS);
  await flow('write agreement', SPEC);
  await flow('stage build');
  await flow('ticket T1 --state doing');
  git('switch', '-qc', 'feature/x');
  await flow('ticket T1 --state done');
  for (const p of ['B-1', 'UI-1']) await flow(`result ${p} pass --how test`);
  await flow('stage deliver');
  await flow('stage done');
  git('switch', '-q', 'develop');
  await flow('start --title Second', 'b');
  assert.match(await flow('status'), /Work item 2: Second/);
  await refused('comment --preview', /comment has no --preview/);
});

test('a branch with a name of its own belongs to the item that used it, and to no other', async () => {
  const { flow, git, commit, refused, repo, env } = place();
  const branchOf = async (id) => { const { readItem, openRepo } = await import('../tools/flow/store.mjs'); Object.assign(process.env, env); return readItem(openRepo(repo), id).branch; };
  for (const id of ['1', '2']) {
    await flow(`start ${id} --title "Item ${id}"`, 'story');
    await flow(`aspects ${id} concepts=known domain=known behaviour=known ui=known architecture=none`);
    await flow(`write ${id} agreement`, SPEC);
    await flow(`stage ${id} plan`);
    await flow(`ticket ${id} add --title Filter --covers B-1,UI-1`, 'x');
    await flow(`stage ${id} build`);
  }
  git('switch', '-qc', 'feature-a');
  commit('a.txt');
  await flow('ticket 1 T1 --state doing');
  assert.equal(await branchOf('1'), 'feature-a');
  await flow('ticket 2 T1 --state doing');
  assert.notEqual(await branchOf('2'), 'feature-a');
  assert.match(await refused('status', /which work item/), /1 \(Item 1/);

  git('switch', '-qc', 'feature-b'); // nothing was sent yet, so the later branch counts
  await flow('ticket 1 T1 --state todo');
  await flow('ticket 1 T1 --state doing');
  assert.equal(await branchOf('1'), 'feature-b');
  git('switch', '-qc', 'wi/2-x');
  await flow('ticket 1 T1 --state todo');
  await flow('ticket 1 T1 --state doing');
  assert.equal(await branchOf('1'), 'feature-b', 'a branch that names another item is not taken');
});

test('the command works as a program of its own, also several at once', async () => {
  const { repo, env, flow } = place();
  const words = (...a) => run(FLOW, a, { cwd: repo, env, input: 'text\n' });
  assert.match((await words('start', '--title', 'x')).out, /Work item 1: x/);
  const all = await Promise.all([1, 2, 3, 4].map(() => words('finding', 'add', '--from', 'review')));
  assert.deepEqual(all.map((r) => r.code), [0, 0, 0, 0], all.map((r) => r.err).join());
  assert.equal((await flow('read findings')).split('\n').length, 4, 'none is lost');
  const bad = await words('nonsense');
  assert.deepEqual([bad.code, bad.out], [1, '']);
  assert.match(bad.err, /unknown command/);
});
