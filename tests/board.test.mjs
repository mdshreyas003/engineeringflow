// The command line from a story to a merge, against a stand-in for Azure DevOps.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { startFake } from '../test-support/fake-azure.mjs';
import { FLOW, LEVELS, SPEC, place } from '../test-support/place.mjs';

test('with Azure DevOps: plan, step back from a review comment, and merge, each step sent once', async () => {
  const fake = await startFake();
  try {
    const { dir, flow, refused, git, commit, guard } = place(fake.env);
    fake.db.remote = join(dir, 'shop.git');
    const story = fake.add('User Story', 'Hide closed orders', { 'System.Description': '<p>As a planner I want to see open orders.</p>' });
    const id = story.id;
    const F = `node "${FLOW}"`;
    assert.match(await flow('connect'), /"To Do", "In Progress", "Done"/);
    await refused('start --title x', /needs the number/);

    // Start: the work item is claimed.
    assert.match(await flow(`start ${id}`), /Waits for publish: the work item in progress, assigned to you/);
    assert.match(await flow('read story'), /see open orders/);
    assert.equal(fake.db.writes.length, 0, 'nothing is sent before publish');
    assert.match((await guard(`${F} publish`)).permissionDecisionReason, /work item 100.*in progress, assigned to you/);
    assert.equal(await guard(`${F} publish --preview`), null);
    assert.equal((await guard(`${F} comment < c.md && ${F} publish`)).permissionDecision, 'deny', 'the question would not name the comment');
    await flow('publish');
    assert.equal(story.fields['System.State'], 'Active');
    assert.equal(story.fields['System.AssignedTo'].uniqueName, 'dev@example.test');

    // Plan.
    await flow(LEVELS);
    await flow('write agreement', SPEC);
    await flow('stage plan');
    await flow('ticket add --title Filter --covers B-1', '**Delivers:** the filter');
    await flow('ticket add --title Empty --covers UI-1 --after T1', '**Delivers:** the empty text');
    assert.match(await flow('publish'), /Nothing waits/, 'an unapproved plan is not sent');
    await refused('publish --push', /"main" is not the branch of work item/);
    await flow('stage build');
    await flow('ticket T1 --state doing');
    assert.match(await flow('publish --preview'), /=== the spec\n\n# Orders[\s\S]*=== new ticket T1 "Filter"/);
    await flow('publish');
    const byTitle = (t) => [...fake.db.items.values()].find((w) => w.fields['System.Title'] === t);
    const spec = byTitle('SPEC: Hide closed orders');
    assert.match(spec.fields['System.Description'], /<td>UI-1<\/td>/);
    assert.equal(byTitle('Filter').fields['System.State'], 'In Progress');
    assert.ok(byTitle('Empty').relations.some((r) => r.rel.endsWith('Dependency-Reverse') && r.url.endsWith(`/${byTitle('Filter').id}`)));
    assert.match(await flow('refresh'), /Nothing changed on Azure DevOps[\s\S]*Next: continue T1/);
    assert.match(await flow('publish'), /Nothing waits/);

    // Build and raise the pull request with one approval.
    git('switch', '-qc', `wi/${id}-orders`);
    commit('filter.txt');
    await flow('ticket T1 --state done');
    await flow('ticket T2 --state doing');
    await flow('publish');
    commit('empty.txt');
    await flow('ticket T2 --state done');
    await flow('result B-1 pass --how "OrderTests"');
    await flow('result UI-1 pass --how "tried by hand"');
    await flow('stage deliver');
    await flow('write pr', '## What and why\nPlanners see open orders.');
    await refused('publish', /publish --push/);
    assert.match((await guard('git push -u origin HEAD')).permissionDecisionReason, /pushes 2 commit\(s\) on wi\/100-orders: "empty.txt", "filter.txt"/);
    const question = (await guard(`${F} publish --push`)).permissionDecisionReason;
    assert.match(question, /=== the pull request "[^"]*"\n[\s\S]*## Results/, 'the question shows the text itself');
    assert.match(question, /2 commit\(s\) on wi\/100-orders.*T2 done.*the pull request/);
    await flow('publish --push');
    const pr = [...fake.db.prs.values()][0];
    assert.match(pr.description, new RegExp(`agreed points: #${spec.id}[\\s\\S]*\\| UI-1 \\| pass \\| tried by hand \\|`));
    assert.equal(git('rev-list', '--count', `origin/wi/${id}-orders..HEAD`), '0');

    // A reviewer shows that the agreement is wrong.
    const thread = fake.thread(pr.pullRequestId, 'Closed orders should stay visible for a day', '/filter.txt');
    assert.match(await flow('review'), new RegExp(`\\[${thread.id}\\] active /filter.txt:1[\\s\\S]*stay visible`));
    await refused('merge --strategy squash', /1 review comment\(s\) open/);
    const next = SPEC.replace('then it is hidden', 'then it is hidden after a day');
    assert.match(await flow('write agreement --because "planners fix mistakes the same day"', next), /B-1 changed \(r2\)[\s\S]*back in shape[\s\S]*needs a new ticket: B-1 r2[\s\S]*checked again: B-1 r2/);
    await flow('stage plan');
    await flow('ticket add --title Delay --covers B-1', '**Delivers:** the delay');
    await flow('stage build');
    await flow('ticket T3 --state doing');
    await flow(`reply ${thread.id} --state pending`, 'Agreed, that will change.');
    await flow('publish');
    assert.equal(pr.isDraft, true, 'nobody merges the old version');
    assert.match(spec.fields['System.Description'], /B-1 r2: Given a closed order/);
    assert.match(fake.db.comments.get(spec.id)[0].text, /planners fix mistakes the same day/);
    assert.equal(thread.status, 'pending');
    assert.equal(byTitle('Filter').fields['System.State'], 'Done', 'a done ticket stays as it is');

    commit('delay.txt');
    await flow('ticket T3 --state done');
    await refused('stage done', /merge does that/);
    await flow('stage deliver');
    await refused('merge --strategy squash', /B-1 r2 \(outdated\)/);
    await flow('result B-1 pass --how "OrderTests.Delay"');
    await flow(`reply ${thread.id} --state fixed`, 'Closed orders now stay for a day, in delay.txt.');
    await flow('publish --push');
    assert.equal(pr.isDraft, false);
    assert.equal(thread.status, 'fixed');
    assert.equal(thread.comments.length, 3);
    assert.match(pr.description, /B-1 r2 \| pass \| OrderTests.Delay/);

    // Merge. A last check changes the results in the pull request; the merge takes that along.
    await flow('result UI-1 pass --how "tried once more"');
    fake.db.policies[0].status = 'running';
    await refused('merge --strategy squash', /Build is running/);
    fake.db.policies[0].status = 'approved';
    assert.match((await guard(`${F} merge --strategy squash`)).permissionDecisionReason, /merges pull request \d+ \(squash\).*work item 100.*sends: the new text of pull request \d+\.\n\n=== [\s\S]*tried once more/, 'the question shows the text itself');
    assert.match(await flow('merge --strategy squash'), /merged/);
    assert.match(pr.description, /tried once more/);
    assert.equal(story.fields['System.State'], 'Closed');
    assert.equal(spec.fields['System.State'], 'Done');
    assert.match(await flow(`status ${id}`), /Stage: done/);
  } finally { await fake.stop(); }
});
