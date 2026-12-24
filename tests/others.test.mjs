// What goes wrong when others work on the same items, or when a publish stops half way. Runs in this process, against the stand-in.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { htmlToText, mdToHtml } from '../tools/ado/lib.mjs';
import { connect, merge, publish, refresh } from '../tools/flow/board.mjs';
import * as m from '../tools/flow/model.mjs';
import { currentId, lock, openRepo, ownBranch, readDoc, readDocs, remember, saveDoc, saveItem } from '../tools/flow/store.mjs';
import { startFake } from '../test-support/fake-azure.mjs';

const dirs = [];
let fake;
const folder = () => { const d = mkdtempSync(join(tmpdir(), 'flow-')); dirs.push(d); return d; };
before(async () => { fake = await startFake(); Object.assign(process.env, fake.env); });
after(async () => { await fake.stop(); for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 3 }); });

const TEXT = '**Goal:** x\n\n## Behaviour\n- B-1: Given Müller, when he logs in, then "hello"\n- B-2: b';

// A story that is agreed and planned, with one ticket in progress, all of it on the board.
async function planned({ args = {}, sent = true, repo = { cwd: folder(), dir: folder(), branch: '' } } = {}) {
  const story = fake.add('User Story', 'Orders', { 'System.Description': '<p>a</p>' });
  const { config } = await connect({ mode: 'local' }, args);
  const item = m.newItem(story.id, '');
  await refresh(repo, config, item);
  item.board.want = 'doing';
  for (const a of m.ASPECTS) item.aspects[a] = { level: 'known' };
  saveDoc(repo, item.id, 'agreement', m.applyAgreement(item, TEXT).text);
  m.confirm(item);
  item.stage = 'build';
  item.tickets.push({ key: 'T1', title: `Filter ${story.id}`, covers: { 'B-1': 1, 'B-2': 1 }, after: [], state: 'doing' });
  saveDoc(repo, item.id, 'T1', '**Delivers:** x');
  if (sent) await publish(repo, config, item);
  const on = (id) => fake.db.items.get(id);
  return { story, repo, config, item, spec: () => on(item.board.spec.id), task: () => on(item.tickets[0].board.id), again: (o) => refresh(repo, config, item, o), send: (o) => publish(repo, config, item, o) };
}
const waits = ({ repo, item }) => m.pending(item, readDocs(repo, item)).map((o) => o.label);
const html = (w) => w.fields['System.Description'];
const edit = (w, a, b) => { assert.ok(html(w).includes(a), html(w)); w.fields['System.Description'] = html(w).replace(a, b); };

test('the editor of the board writes umlauts and dashes differently, and that is no change', async () => {
  const x = await planned();
  edit(x.spec(), 'Müller', 'M&uuml;ller');
  edit(x.spec(), '"hello"', '&#34;hello&quot;');
  assert.deepEqual(await x.again(), ['the spec was edited on the board; its points are the same']);
  assert.deepEqual(waits(x), []);
});

test('a spec that cannot be read any more, and a change that is taken back, do not block the work', async () => {
  const x = await planned();
  const was = html(x.spec());
  edit(x.spec(), 'B-1: Given', 'B-1 Given');
  assert.match((await x.again()).join(), /can't be read any more/);
  await assert.rejects(x.send(), /changed both on the board and here/);
  x.spec().fields['System.Description'] = was;
  await x.again();
  assert.deepEqual(await x.send(), []);
  edit(x.spec(), 'B-1: Given', 'B-1 Given');
  await x.again({ take: 'mine' });
  assert.deepEqual(await x.send(), ['the changed spec']);
  assert.match(html(x.spec()), /B-1: Given/);
});

test('a revision that somebody else raised keeps its number', async () => {
  const x = await planned();
  edit(x.spec(), '<li>B-2: b', '<li>B-2 r3: c');
  await x.again({ take: 'board' });
  assert.equal(x.item.points['B-2'].rev, 3);
  assert.match(readDoc(x.repo, x.item.id, 'agreement'), /- B-2 r3: c/);
  assert.equal(x.item.changes[0].sent, true, 'the reason is on the board already');
});

test('every waiting comment is sent, each one once', async () => {
  const x = await planned();
  x.item.comments.push({ on: 'story', text: 'one' }, { on: 'story', text: 'two' });
  await x.send();
  assert.deepEqual(fake.db.comments.get(x.story.id).map((c) => c.text), ['<p>one</p>', '<p>two</p>']);
  assert.deepEqual(waits(x), []);
});

test('a ticket whose creation was not confirmed is found again instead of made twice', async () => {
  const x = await planned({ sent: false });
  const { tickets: [t] } = structuredClone(x.item);
  await x.send();
  x.item.tickets = [t]; // as if the session had stopped before the answer came
  await x.again();
  assert.deepEqual([x.item.tickets.length, x.item.tickets[0].key], [1, 'T1']);
  assert.ok(!waits(x).some((l) => /new ticket/.test(l)));
});

test('after a lost answer, publish asks for a refresh, and the spec is not made twice', async () => {
  const x = await planned({ sent: false });
  fake.db.fail = (method, path) => method === 'POST' && /workitems/i.test(path);
  await assert.rejects(x.send(), /not certain whether this step arrived: the spec\. Run refresh first/);
  await x.send();
  delete x.item.board.spec; // as if its answer had been lost
  await x.again();
  assert.ok(!waits(x).some((l) => /spec/.test(l)), waits(x).join());
});

test('a removed ticket stays removed on a board that only knows "Closed"', async () => {
  const x = await planned({ args: { 'ticket-type': 'Bug' } });
  x.item.tickets[0].state = 'removed';
  await x.send();
  assert.equal(x.task().fields['System.State'], 'Closed');
  await x.again();
  assert.equal(x.item.tickets[0].state, 'removed');
  assert.deepEqual(m.uncovered(x.item), ['B-1', 'B-2']);
});

test('a work item that a colleague took meanwhile is not taken away', async () => {
  const x = await planned({ sent: false });
  x.story.fields['System.AssignedTo'] = { displayName: 'Ana', uniqueName: 'ana@example.test' };
  await assert.rejects(x.send(), /assigned to ana@example.test now/);
  assert.equal(x.story.fields['System.State'], 'New');
});

test('a work item that a colleague took before the first publish can stay with them, or be taken over', async () => {
  const x = await planned({ sent: false });
  x.story.fields['System.AssignedTo'] = { displayName: 'Ana', uniqueName: 'ana@example.test' };
  await assert.rejects(x.send(), /assigned to ana@example.test now.*leave it with them/);
  assert.match((await x.again()).join('\n'), /stays with ana@example.test/);
  assert.ok(!waits(x).some((l) => /work item/.test(l)), waits(x).join());
  await x.send();
  assert.match(x.spec().fields['System.Title'], /^SPEC/);
  assert.equal(x.story.fields['System.AssignedTo'].displayName, 'Ana');

  const y = await planned({ sent: false });
  y.story.fields['System.AssignedTo'] = { displayName: 'Ana', uniqueName: 'ana@example.test' };
  await y.again();
  Object.assign(y.item.board, { want: 'doing', takeover: 'ana@example.test' });
  await y.again();
  await y.send();
  assert.notEqual(y.story.fields['System.AssignedTo'].uniqueName, 'ana@example.test');

  // The yes was for Ana. If it is Ben's by now, it is asked again.
  const z = await planned({ sent: false });
  z.item.board.takeover = 'ana@example.test';
  z.story.fields['System.AssignedTo'] = { displayName: 'Ben', uniqueName: 'ben@example.test' };
  await assert.rejects(z.send(), /assigned to ben@example.test now/);
});

test('cancelling leaves the story and the tickets of a colleague alone', async () => {
  const x = await planned();
  for (const w of [x.story, x.task()]) w.fields['System.AssignedTo'] = { displayName: 'Ana', uniqueName: 'ana@example.test' };
  await x.again();
  const states = [x.story.fields['System.State'], x.task().fields['System.State']];
  x.item.stage = 'cancelled';
  x.item.board.want = 'todo';
  assert.ok(!waits(x).some((l) => /work item no longer/.test(l)), waits(x).join());
  await x.send();
  assert.deepEqual([x.story.fields['System.State'], x.task().fields['System.State']], states);
});

test('a work item that is given to somebody else later is news, and is not claimed back', async () => {
  const x = await planned();
  x.story.fields['System.AssignedTo'] = { displayName: 'Ana', uniqueName: 'ana@example.test' };
  await x.again();
  assert.deepEqual(waits(x), []);
  x.item.comments.push({ on: 'story', text: 'still working' });
  assert.deepEqual(await x.send(), ['a comment on the work item']);
  assert.equal(x.story.fields['System.AssignedTo'].uniqueName, 'ana@example.test');
});

test('a ticket that a colleague has is neither given back nor closed from here', async () => {
  const x = await planned();
  x.task().fields['System.AssignedTo'] = { displayName: 'Ana', uniqueName: 'ana@example.test' };
  await x.again();
  for (const state of ['todo', 'doing', 'done']) assert.throws(() => m.setTicketState(x.item, x.item.tickets[0], state), /taken by ana@example.test/);
  assert.equal(x.task().fields['System.AssignedTo'].uniqueName, 'ana@example.test');
});

test('a ticket that a colleague took before the publish does not block it, and stays as they left it', async () => {
  for (const state of ['doing', 'done', 'removed']) {
    const x = await planned();
    x.item.tickets[0].state = state;
    if (state === 'doing') { x.item.tickets[0].board.is = 'todo'; x.task().fields['System.State'] = 'To Do'; }
    x.task().fields['System.AssignedTo'] = { displayName: 'Ana', uniqueName: 'ana@example.test' };
    const was = x.task().fields['System.State'];
    await assert.rejects(x.send(), /T1 is assigned to ana@example.test/, state);
    assert.match((await x.again()).join(), /T1 is with ana@example.test now/);
    assert.deepEqual(waits(x), []);
    assert.deepEqual([x.task().fields['System.State'], x.task().fields['System.AssignedTo'].uniqueName], [was, 'ana@example.test']);
  }
});

test('after a cancel, a story that a colleague takes is theirs', async () => {
  const x = await planned();
  const cancel = () => { x.item.stage = 'cancelled'; x.item.board.want = 'todo'; };
  x.story.fields['System.AssignedTo'] = { displayName: 'Ana', uniqueName: 'ana@example.test' };
  cancel();
  await assert.rejects(x.send(), /is with ana@example.test now/);
  await x.again();
  assert.ok(!waits(x).some((w) => /no longer in progress/.test(w)));
  assert.equal(x.story.fields['System.State'], 'Active');
  // Taken after the cancel was sent.
  x.story.fields['System.AssignedTo'] = { displayName: 'Dev', uniqueName: 'dev@example.test' };
  await x.again();
  cancel();
  await x.send();
  assert.deepEqual([x.story.fields['System.State'], x.item.board.want], ['New', undefined]);
  x.story.fields['System.State'] = 'Active';
  await x.again();
  assert.deepEqual(waits(x), []);
});

test('a list that somebody adds below a point is noticed', async () => {
  const x = await planned();
  edit(x.spec(), '"hello"', '"hello"<ul><li>but not for admins</li></ul>');
  assert.match((await x.again()).join(), /can't be read any more/);
});

test('a point that wraps to the next line is the same on the board', async () => {
  const x = await planned();
  const text = '**Goal:** x\n\n## Behaviour\n- B-1: Given a closed order, when the list opens,\nthen it is hidden';
  assert.equal(m.parseAgreement(htmlToText(mdToHtml(text))).found.get('B-1').text, m.parseAgreement(text).found.get('B-1').text);
  assert.deepEqual(waits(x), []);
});

test('an item that others tagged "planned" is not taken for a ticket', async () => {
  const x = await planned();
  const other = fake.add('Task', 'Book the room', { 'System.Tags': 'planned', 'System.Description': '<p>for Monday</p>' });
  x.story.relations.push({ rel: 'System.LinkTypes.Hierarchy-Forward', url: `x/${other.id}` });
  assert.deepEqual(await x.again(), []);
  assert.equal(x.item.tickets.length, 1);
});

test('a ticket that goes out as done shows who did it', async () => {
  const x = await planned({ sent: false });
  x.item.tickets[0].state = 'done';
  await x.send();
  assert.deepEqual([x.task().fields['System.State'], x.task().fields['System.AssignedTo'].uniqueName], ['Done', 'dev@example.test']);
});

test('a board state that was added later is looked up', async () => {
  const x = await planned();
  x.config.states.Task = x.config.states.Task.filter((s) => s.name !== 'In Progress');
  await x.again();
  assert.equal(x.item.tickets[0].state, 'doing');
  assert.deepEqual(waits(x), []);
});

// ---------- the pull request ----------

async function raised() {
  const [bare, cwd] = [folder(), folder()];
  const git = (...a) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  execFileSync('git', ['init', '-q', '-b', 'main', cwd]);
  for (const [k, v] of [['user.name', 'Dev'], ['user.email', 'dev@example.test'], ['commit.gpgsign', 'false']]) git('config', k, v);
  const commit = (name) => { writeFileSync(join(cwd, name), name); git('add', '.'); git('commit', '-qm', name); };
  commit('a');
  git('remote', 'add', 'origin', bare);
  git('push', '-q', '-u', 'origin', 'main');
  fake.db.remote = bare;
  const repo = { cwd, dir: folder(), branch: 'main' };
  const x = await planned({ repo });
  repo.branch = `wi/${x.item.id}-x`;
  git('switch', '-qc', repo.branch);
  commit('b');
  x.item.tickets[0].state = 'done';
  for (const id of ['B-1', 'B-2']) m.setResult(x.item, id, { result: 'pass', how: 'test' });
  x.item.stage = 'deliver';
  saveDoc(repo, x.item.id, 'pr', 'Why');
  await x.send({ push: true });
  return { ...x, git, commit, bare, pr: fake.db.prs.get(x.item.pr.id), finish: () => merge(repo, x.config, x.item, 'squash') };
}

test('the pull request: edits of others, a failed step, unpushed commits and a foreign commit', async () => {
  const x = await raised();
  assert.match(x.pr.description, /B-1 \| pass/);

  // Somebody edits its text and title.
  x.pr.description += '\n\nRollback: written by Ana';
  x.pr.title = 'A better title';
  m.setResult(x.item, 'B-1', { result: 'pass', how: 'again' });
  await assert.rejects(x.send(), /edited on Azure DevOps meanwhile/);
  assert.match((await x.again()).join(), /was edited there.*"Rollback: written by Ana"/);
  await x.send();
  assert.equal(x.pr.title, 'A better title');
  assert.match(x.pr.description, /B-1 \| pass \| again/);

  // The status of a reply fails: the reply is not posted twice.
  const th = fake.thread(x.pr.pullRequestId, 'why?');
  x.item.replies.push({ thread: String(th.id), state: 'closed', text: 'Because.' });
  fake.db.fail = (method, path) => method === 'PATCH' && /threads/.test(path);
  await assert.rejects(x.send(), /busy/);
  await x.send();
  assert.deepEqual([th.comments.length, th.status], [2, 'closed']);

  // "Fixed" is only said together with the fix, also from another branch.
  x.commit('c');
  x.item.replies.push({ thread: String(th.id), state: 'fixed', text: 'Done.' });
  await assert.rejects(x.send(), /publish --push/);
  const { branch } = x.repo;
  x.git('switch', '-q', 'main');
  x.repo.branch = 'main';
  await assert.rejects(x.send(), new RegExp(`switch to ${branch}`));
  x.git('switch', '-q', branch);
  x.repo.branch = branch;
  await x.send({ push: true });

  // A commit that was never checked here is not merged.
  const mine = x.git('rev-parse', 'HEAD');
  x.commit('foreign');
  x.git('push', '-q');
  x.git('reset', '-q', '--hard', mine);
  await assert.rejects(x.finish(), /Somebody else pushed/);
  assert.equal(x.pr.status, 'active');
  x.git('merge', '-q', '--ff-only', `origin/${x.repo.branch}`);
  assert.ok((await x.finish()).sent.some((s) => /merged/.test(s)));

  // The next item starts on the old branch: its pull request and commits are not its own.
  const next = m.newItem(fake.add('User Story', 'Next').id, 'Next');
  saveItem(x.repo, x.item);
  assert.equal(ownBranch(x.repo, x.config, next), false);
  await refresh(x.repo, x.config, next);
  assert.equal(next.pr, undefined);
  await assert.rejects(publish(x.repo, x.config, next, { push: true }), /is not the branch of work item/);
});

test('a later ticket is linked to the pull request, and answers do not move to the next one', async () => {
  const x = await raised();
  x.item.tickets.push({ key: 'T2', title: 'Later', covers: { 'B-1': 1 }, after: [], state: 'todo' });
  saveDoc(x.repo, x.item.id, 'T2', '**Delivers:** y');
  x.item.stage = 'build';
  await x.send();
  assert.ok(x.pr.workItemRefs.some((w) => w.id === String(x.item.tickets[1].board.id)));
  x.item.replies.push({ thread: '1', state: 'closed', text: 'late', posted: true });
  x.pr.status = 'abandoned';
  assert.match((await x.again()).join(), /was abandoned.*1 waiting answer/);
  assert.deepEqual([x.item.pr, x.item.replies.filter((r) => !r.sent)], [null, []]);
});

test('a pull request of a shared branch is not taken for the one of the work item', async () => {
  const repo = { cwd: folder(), dir: folder(), branch: 'develop' };
  const x = await planned({ sent: false, repo });
  const release = { pullRequestId: 900, status: 'active', title: 'Release 5', description: 'release notes', sourceRefName: 'refs/heads/develop', targetRefName: 'refs/heads/main', reviewers: [], threads: [], repository: { project: { id: 'pid' } }, createdBy: { displayName: 'Ana' } };
  fake.db.prs.set(900, release);
  fake.db.remote = null;
  x.item.branch = 'develop';
  assert.match((await x.again()).join(), /pull request 900 "Release 5" is open for this branch, but not linked/);
  assert.equal(x.item.pr, undefined);
  assert.deepEqual(await x.again(), [], 'it is said once');
  release.workItemRefs = [{ id: String(x.item.id) }];
  await x.again();
  assert.equal(x.item.pr?.id, 900, 'a linked one is used');
  fake.db.prs.delete(900);
});

// ---------- which item, and one command at a time ----------

test('a command never guesses which work item is meant', () => {
  const repo = { cwd: folder(), dir: folder(), branch: 'main' };
  const add = (id, stage, branch) => saveItem(repo, { ...m.newItem(id, `Item ${id}`), stage, branch });
  assert.throws(() => currentId(repo), /begin with: start/);
  add('1', 'cancelled');
  assert.throws(() => currentId(repo), /name its number: 1/);
  add('2', 'build', 'feature/x');
  assert.equal(currentId(repo), '2');
  assert.equal(currentId({ ...repo, branch: 'feature/x' }), '2');
  assert.throws(() => currentId({ ...repo, branch: 'wi/9-other' }), /no record for the branch/);
  assert.throws(() => currentId({ ...repo, branch: 'wi/1-old' }), /belongs to 1 .*Open: 2/);
  add('3', 'shape');
  assert.throws(() => currentId(repo), /which work item/);
  // A second item that begins on the branch of the first is not mixed up with it.
  add('4', 'build', 'wi/4-x');
  remember({ ...repo, branch: 'wi/4-x' }, '3');
  assert.throws(() => currentId({ ...repo, branch: 'wi/4-x' }), /belongs to 4 .*last one named here was 3/);
  remember({ ...repo, branch: 'wi/4-x' }, '4');
  assert.equal(currentId({ ...repo, branch: 'wi/4-x' }), '4');
  const own = (id, branch) => ownBranch({ ...repo, branch }, {}, m.newItem(id, 'x'));
  assert.deepEqual([own('3', 'wi/3-x'), own('3', 'wi/2-x'), own('3', 'feature/x'), own('3', 'feature/y'), own('3', 'main')], [true, false, false, true, false]);
});

test('a lock left behind by a command that died does not stop the next one', () => {
  const dir = folder();
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  writeFileSync(join(dir, 'lock'), String(dead));
  lock({ dir });
  assert.ok(openRepo(dir).name);
});
