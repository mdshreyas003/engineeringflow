// The command line when others work on the same items. Details of single cases are in others.test.mjs.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { startFake } from '../test-support/fake-azure.mjs';
import { LEVELS, SPEC, place } from '../test-support/place.mjs';

test('what others change on the board is noticed, and nothing of theirs is overwritten', async () => {
  const fake = await startFake();
  try {
    const { flow, refused, git } = place(fake.env);
    const story = fake.add('User Story', 'Orders', { 'System.Description': '<p>a</p>' });
    await flow('connect');
    await flow(`start ${story.id}`);
    await flow(LEVELS);
    await flow('write agreement', SPEC);
    await flow('stage plan');
    await flow('ticket add --title Filter --covers B-1,UI-1', '**Delivers:** the filter');
    await flow('stage build');
    await flow('publish');
    const spec = [...fake.db.items.values()].find((w) => w.fields['System.Title'].startsWith('SPEC'));
    const task = [...fake.db.items.values()].find((w) => w.fields['System.Title'] === 'Filter');

    // The spec: the developer decides, and a changed point becomes a new revision.
    spec.fields['System.Description'] = spec.fields['System.Description'].replace('then it is hidden', 'then it is grey');
    assert.match(await flow('refresh'), /B-1 was changed on the board\. Here: "[^"]*hidden" · On the board: "[^"]*grey"/);
    await flow('write agreement --because "mine"', SPEC.replace('is hidden', 'is gone'));
    await flow('stage build');
    await refused('publish', /changed both on the board and here/);
    assert.match(await flow('refresh --take board'), /B-1/);
    assert.match(await flow('read agreement'), /B-1 r3: .*grey/);
    await flow('stage build');
    await flow('publish');
    assert.match(spec.fields['System.Description'], /grey/);

    // The story and the comments.
    story.fields['System.Description'] = '<p>b</p>';
    fake.comment(task.id, 'Use the shared list please');
    git('switch', '-qc', `wi/${story.id}-x`);
    assert.match(await flow('ticket T1 --state doing'), /text of the work item was changed[\s\S]*comment on T1 by Reviewer: Use the shared list/);

    // A colleague took the ticket meanwhile.
    task.fields['System.AssignedTo'] = { displayName: 'Ana', uniqueName: 'ana@example.test' };
    await refused('publish', /assigned to ana@example.test/);
    assert.equal(task.fields['System.State'], 'To Do');
    delete task.fields['System.AssignedTo'];
    await flow('publish');
    await flow('ticket T1 --state done');
    fake.comment(story.id, 'Keep the order of today');
    await refused('stage deliver', /Keep the order of today[\s\S]*story was changed/);
    await flow('seen');
    await flow('stage deliver');

    // Cancelling gives everything back.
    await flow('cancel --because "not needed any more"');
    await flow('publish');
    assert.equal(story.fields['System.State'], 'New');
    assert.equal(story.fields['System.AssignedTo'], undefined);
    assert.equal(spec.fields['System.State'], 'Removed');
    assert.match(fake.db.comments.get(story.id).at(-1).text, /not needed any more/);
  } finally { await fake.stop(); }
});

test('Claude Code sends only what the question showed, however the command is written', async () => {
  const fake = await startFake();
  try {
    const { flow, refused, guard } = place({ ...fake.env, CLAUDECODE: '1' });
    const F = 'node "/x/tools/flow/flow.mjs"';
    const story = fake.add('User Story', 'Orders', { 'System.Description': '<p>a</p>' });
    await flow('connect');
    await flow(`start ${story.id}`);
    await refused('publish', /not asked about exactly this/);

    assert.equal((await guard(`${F} publish`)).permissionDecision, 'ask');
    await flow('comment', 'written after the question');
    await refused('publish', /not asked about exactly this/);
    await refused('publish', /not asked about exactly this/);
    assert.equal(fake.db.writes.length, 0);

    const long = 'x'.repeat(5200);
    await flow('comment', long);
    const asked = (await guard(`${F} publish`)).permissionDecisionReason;
    assert.match(asked, /written after the question/);
    assert.match(asked, /\[200 more characters are not shown here/);
    await flow('publish');
    assert.equal(fake.db.comments.get(story.id).length, 2);
    await flow('comment', 'again');
    await refused('publish', /not asked/); // one yes, one publish
    assert.equal((await guard(`${F} merge`)).permissionDecision, 'deny');
  } finally { await fake.stop(); }
});

test('a cancelled work item that is taken up again is claimed again, without a word about stopping', async () => {
  const fake = await startFake();
  try {
    const { flow } = place(fake.env);
    const story = fake.add('User Story', 'Orders', { 'System.Description': '<p>a</p>' });
    await flow('connect');
    await flow(`start ${story.id}`);
    await flow('publish');
    await flow(`cancel ${story.id} --because "not now"`);
    const again = await flow(`stage ${story.id} shape`);
    assert.doesNotMatch(again, /given back|assigned to nobody|a comment on the work item/);
    assert.equal(story.fields['System.State'], 'Active');
    assert.equal(fake.db.comments.get(story.id).length, 0);
  } finally { await fake.stop(); }
});

test('work that is planned already or belongs to someone else is recognised', async () => {
  const fake = await startFake();
  try {
    const one = place(fake.env);
    const story = fake.add('User Story', 'Orders', { 'System.Description': '<p>a</p>' });
    await one.flow('connect');
    await one.flow(`start ${story.id}`);
    await one.flow(LEVELS);
    await one.flow('write agreement', SPEC);
    await one.flow('stage plan');
    await one.flow('ticket add --title Filter --covers B-1,UI-1', '**Delivers:** the filter');
    await one.flow('stage build');
    await one.flow('publish');

    const two = place(fake.env); // a colleague, with an empty workspace
    story.fields['System.AssignedTo'] = { displayName: 'Ana', uniqueName: 'ana@example.test' };
    await two.flow('connect');
    const seen = await two.flow(`start ${story.id}`);
    assert.match(seen, /assigned to ana@example.test[\s\S]*Stage: build[\s\S]*covers B-1, UI-1/);
    assert.doesNotMatch(seen, /Waits for publish/);
    assert.match(await two.flow(`start ${story.id} --claim`), /Waits for publish: the work item in progress, assigned to you$/m);

    // A pull request that somebody else merged is a fact.
    two.git('switch', '-qc', `wi/${story.id}-x`);
    two.commit('a.txt');
    await two.flow('ticket T1 --state doing');
    await two.flow('ticket T1 --state done');
    for (const p of ['B-1', 'UI-1']) await two.flow(`result ${p} pass --how x`);
    await two.flow('stage deliver');
    await two.flow('write pr', 'text');
    await two.flow('publish --push');
    const pr = [...fake.db.prs.values()][0];
    await two.flow('result UI-1 fail --how "text is missing"');
    pr.status = 'completed';
    assert.match(await two.flow('refresh'), /is merged, so this work item is done\. Still open: open findings: F1[\s\S]*Stage: done/);
  } finally { await fake.stop(); }
});

test('one yes covers one command: not another strategy, a later commit, another title or a second run', async () => {
  const fake = await startFake();
  try {
    const { dir, flow, refused, guard, git, commit } = place({ ...fake.env, CLAUDECODE: '1' });
    fake.db.remote = join(dir, 'shop.git');
    const F = 'node "/x/tools/flow/flow.mjs"';
    const ask = async (words) => { const g = await guard(`${F} ${words}`); assert.equal(g.permissionDecision, 'ask', g.permissionDecisionReason); return g.permissionDecisionReason; };
    const NOT = /not asked about exactly this/;
    const story = fake.add('User Story', 'Orders', { 'System.Description': '<p>a</p>' });
    await flow('connect');
    await flow(`start ${story.id}`);
    await flow(LEVELS);
    await flow('write agreement', SPEC);
    await flow('stage plan');
    await flow('ticket add --title Filter --covers B-1,UI-1', '**Delivers:** the filter');
    await flow('stage build');
    git('switch', '-qc', `wi/${story.id}-x`);
    await ask('publish');
    await flow('publish');

    // A title that changes after the question.
    await flow('ticket T1 --title "Hide closed orders"');
    assert.match(await ask('publish'), /the changed ticket T1 "Hide closed orders"/);
    await flow('ticket T1 --title "Something else"');
    await refused('publish', NOT);
    await flow('ticket T1 --title Filter --state doing');

    commit('filter.txt');
    await flow('ticket T1 --state done');
    for (const p of ['B-1', 'UI-1']) await flow(`result ${p} pass --how x`);
    await flow('stage deliver');
    await flow('write pr', 'text');
    const writes = fake.db.writes.length;
    await ask('publish --push');
    commit('later.txt');
    await refused('publish --push', NOT);
    assert.equal(fake.db.writes.length, writes);
    await ask('publish --push');
    await flow('publish --push');

    await refused('merge --strategy squash', NOT);
    await ask('merge --strategy squash');
    await refused('merge --strategy rebase', NOT);
    await refused('merge --strategy squash', NOT); // the refused one used up the yes
    assert.match((await guard(`${F} merge --strategy no-ff`)).permissionDecisionReason, /--strategy squash\|/);
    fake.db.policies[0].status = 'running';
    await ask('merge --strategy squash');
    await refused('merge --strategy squash', /Build is running/);
    fake.db.policies[0].status = 'approved';
    await refused('merge --strategy squash', NOT); // the same state, but a second run
    assert.equal([...fake.db.prs.values()][0].status, 'active');
    await ask('merge --strategy squash');
    assert.match(await flow('merge --strategy squash'), /merged/);
  } finally { await fake.stop(); }
});
