// The rules of docs/flow-model.md: revisions, coverage, results, stages and what waits to be sent.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as m from '../tools/flow/model.mjs';
import { parseFlowArgs, sends } from '../tools/flow/args.mjs';

const TEXT = `# Orders
**Goal:** planners see open orders only
**Left out:** export

## Concepts and domain
- D-1: An order is closed when it was invoiced
- D-2 (assumed): Closed orders stay closed

## Behaviour
- B-1: Given an open order, when the list opens, then it is shown

## UI
| Point | Where and when | What the user sees or does |
|---|---|---|
| UI-1 | Orders, none yet | text "No orders yet" |

## Testing
- B-1: endpoint tests`;

const known = { concepts: 'known', domain: 'known', behaviour: 'known', ui: 'known', architecture: 'none' };
function agreed(text = TEXT) {
  const item = m.newItem('1', 'Orders');
  for (const [a, level] of Object.entries(known)) item.aspects[a] = { level };
  m.applyAgreement(item, text);
  m.confirm(item);
  return item;
}
const ticket = (item, covers, state = 'todo', more = {}) => {
  const t = { key: m.nextKey(item), title: 'x', covers: Object.fromEntries(covers.map((id) => [id, item.points[id].rev])), after: [], state, ...more };
  item.tickets.push(t);
  return t;
};
const finish = (item, t) => { if (t.state !== 'doing' || t.again) m.setTicketState(item, t, 'doing'); m.setTicketState(item, t, 'done'); };
const pass = (item, ...ids) => { for (const id of ids) m.setResult(item, id, { result: 'pass', how: 'test' }); };
const change = (text, a, b) => { assert.ok(text.includes(a), a); return text.replace(a, b); };

function delivered() {
  const item = agreed();
  finish(item, ticket(item, ['D-1', 'D-2', 'B-1']));
  finish(item, ticket(item, ['UI-1']));
  pass(item, 'D-1', 'D-2', 'B-1', 'UI-1');
  item.stage = 'deliver';
  return item;
}

// ---------- the agreement ----------

test('points are read from lists and tables, and Testing defines none', () => {
  const { found } = m.parseAgreement(TEXT);
  assert.deepEqual([...found.keys()], ['D-1', 'D-2', 'B-1', 'UI-1']);
  assert.equal(found.get('UI-1').text, 'Orders, none yet → text "No orders yet"');
  assert.equal(found.get('D-2').flag, 'assumed');
});

test('a point that could be overlooked is refused', () => {
  assert.throws(() => m.parseAgreement('- B-1 without a colon'), /with the colon/);
  assert.throws(() => m.parseAgreement('- B-1: a\n- B-1: b'), /twice/);
  assert.throws(() => m.parseAgreement('- B-1: a\n  - and also this'), /list below it/);
  assert.equal(m.parseAgreement('- **B-1:** a\n  goes on').found.get('B-1').text, 'a goes on');
});

test('what looks like a point but is not read as one is named, and good texts give no warning', () => {
  assert.deepEqual(m.overlooked(TEXT), []);
  assert.deepEqual(m.overlooked('**Goal**: g\n**Left out**: l\n\n## UI\nThe list.\n### Orders\n- UI-1: x'), []);
  for (const line of ['  - B-1: a', '1. B-1: a', '| `B-1` | a |', 'B-1: a', '- [ ] B-1: a', '### B-1: a', '- (B-1) a']) {
    assert.match(m.overlooked(`**Goal:** g\n**Left out:** l\n\n## Behaviour\n${line}\n- B-2: b`).join(), /"[^"]*B-1[^"]*" is not read as a point/, line);
  }
  assert.equal(m.parseAgreement('- B-1: a\nB-2: b').found.get('B-1').text, 'a');
  assert.deepEqual([...m.parseAgreement('- B-1: a\n\n## Testing\nas in\n#123 does it\n- B-1: by a test').found.keys()], ['B-1']);
});

test('before it is agreed, a point changes freely; afterwards it needs a reason and gets a revision', () => {
  const item = m.newItem('1', 'x');
  m.applyAgreement(item, '- B-1: a\n- B-2: b');
  m.applyAgreement(item, '- B-1: c');
  assert.deepEqual(Object.keys(item.points), ['B-1']);
  m.confirm(item);
  assert.throws(() => m.applyAgreement(item, '- B-1: d'), /--because/);
  assert.throws(() => m.applyAgreement(item, '- B-7: d'), /B-1 is missing/);
  assert.equal(item.points['B-1'].text, 'c', 'a refused text changes nothing');
  const r = m.applyAgreement(item, '- B-1: d', { because: 'wrong' });
  assert.equal(r.text, '- B-1 r2: d');
  assert.deepEqual([item.changes[0].was, item.changes[0].now, item.changes[0].to], ['c', 'd', 2]);
});

test('better wording keeps the revision', () => {
  const item = agreed();
  m.applyAgreement(item, change(TEXT, 'it is shown', 'the list shows it'), { wording: ['B-1'] });
  assert.equal(item.points['B-1'].rev, 1);
  assert.equal(item.changes.length, 0);
});

test('a change that is dropped before it is confirmed leaves nothing behind', () => {
  const item = delivered();
  m.applyAgreement(item, change(TEXT, 'it is shown', 'it is shown first'), { because: 'review' });
  assert.equal(item.stage, 'shape');
  m.applyAgreement(item, TEXT);
  assert.equal(item.points['B-1'].rev, 1);
  assert.equal(item.changes.length, 0);
  m.confirm(item);
  item.stage = 'build';
  assert.deepEqual(m.blockers(item, 'done'), []);
});

test('several edits of one open change are one revision', () => {
  const item = agreed();
  m.applyAgreement(item, change(TEXT, 'it is shown', 'x'), { because: 'one' });
  m.applyAgreement(item, change(TEXT, 'it is shown', 'y'));
  assert.equal(item.points['B-1'].rev, 2);
  assert.deepEqual(item.changes.map((c) => [c.was, c.now]), [['Given an open order, when the list opens, then it is shown', 'Given an open order, when the list opens, then y']]);
});

test('the third change of a point opens its aspect again', () => {
  const item = agreed('- B-1: a');
  for (const x of ['b', 'c']) { m.applyAgreement(item, `- B-1: ${x}`, { because: 'r' }); m.confirm(item); }
  assert.deepEqual(m.openAspects(item), []);
  m.applyAgreement(item, '- B-1: d', { because: 'r' });
  assert.deepEqual(m.openAspects(item), ['behaviour']);
});

// ---------- stepping back ----------

test('a changed point outdates only what is linked to it', () => {
  const item = delivered();
  m.applyAgreement(item, change(TEXT, 'it is shown', 'it is shown first'), { because: 'review' });
  m.confirm(item);
  assert.deepEqual(m.uncovered(item), ['B-1']);
  assert.deepEqual(m.unproven(item), ['B-1']);
  assert.match(m.blockers(item, 'build')[0], /no ticket covers B-1 r2/);
  finish(item, ticket(item, ['B-1']));
  assert.deepEqual(m.blockers(item, 'deliver'), []);
  assert.match(m.blockers(item, 'done')[0], /B-1 r2 \(outdated\)/);
  pass(item, 'B-1');
  assert.deepEqual(m.blockers(item, 'done'), []);
  assert.equal(item.tickets[0].covers['B-1'], 1, 'a done ticket is history');
});

test('a ticket in progress follows the new revision and starts with its test again', () => {
  const item = agreed();
  const t = ticket(item, ['B-1'], 'doing');
  m.applyAgreement(item, change(TEXT, 'it is shown', 'x'), { because: 'r' });
  m.confirm(item);
  assert.deepEqual([t.covers['B-1'], t.again], [2, ['B-1']]);
  assert.throws(() => m.setTicketState(item, t, 'done'), /Start with its test again/);
  finish(item, t);
  assert.equal(t.state, 'done');
});

test('a withdrawn point needs nothing if it was never built, and a removal if it was', () => {
  const withdrawn = change(TEXT, '- B-1:', '- B-1 (withdrawn):');
  const early = agreed();
  const t = ticket(early, ['B-1']);
  m.applyAgreement(early, withdrawn, { because: 'not wanted' });
  m.confirm(early);
  assert.ok(!m.needed(early).includes('B-1'));
  assert.deepEqual(t.covers, {});
  const late = delivered();
  m.applyAgreement(late, withdrawn, { because: 'not wanted' });
  m.confirm(late);
  assert.deepEqual(m.uncovered(late), ['B-1']);
  assert.deepEqual(m.unproven(late), ['B-1']);
});

test('a small piece has no tickets: a change opens the work item itself again', () => {
  const item = agreed('- B-1: a\n- B-2: b');
  m.buildAsOnePiece(item);
  finish(item, item.tickets[0]);
  pass(item, 'B-1', 'B-2');
  item.stage = 'deliver';
  m.applyAgreement(item, '- B-1: a\n- B-2: c', { because: 'r' });
  m.confirm(item);
  assert.equal(item.tickets.length, 1);
  assert.equal(item.tickets[0].state, 'doing');
  finish(item, item.tickets[0]);
  assert.deepEqual(m.unproven(item), ['B-2'], 'the check of B-1 stays valid');
});

test('a code fix outdates the checks of the points it touches, and makes no ticket', () => {
  const item = delivered();
  const f = m.addFinding(item, { from: 'comment', text: 'null check', touches: ['B-1'], thread: '31' });
  assert.equal(item.stage, 'build');
  assert.match(m.blockers(item, 'deliver')[0], /open findings: F1/);
  m.closeFinding(item, f.id, { fixed: 'commit abc', touches: ['UI-1'] });
  assert.deepEqual(m.unproven(item), ['B-1', 'UI-1']);
  assert.equal(item.tickets.length, 2);
});

test('a failed check opens a finding, and a pass or an accepted gap closes it', () => {
  const item = delivered();
  const f = m.setResult(item, 'UI-1', { result: 'fail', how: 'shows an empty table' });
  assert.equal(f.state, 'open');
  assert.equal(m.setResult(item, 'UI-1', { result: 'fail', how: 'still' }), f, 'no second one');
  pass(item, 'UI-1');
  assert.equal(f.state, 'fixed');
  m.setResult(item, 'UI-1', { result: 'not-checked', how: 'no device' });
  assert.deepEqual(m.unproven(item), ['UI-1'], 'nobody accepted that yet');
  m.setResult(item, 'UI-1', { result: 'not-checked', how: 'no device', accepted: 'rare' });
  assert.deepEqual(m.unproven(item), []);
});

test('an open ticket keeps the work out of deliver, also when an older one covers its point', () => {
  const item = delivered();
  item.stage = 'build';
  ticket(item, ['B-1']);
  assert.match(m.blockers(item, 'deliver')[0], /tickets not done: T3/);
});

test('a changed story has to be looked at before the work goes on', () => {
  const item = delivered();
  item.storyChanged = true;
  assert.match(m.blockers(item, 'done').join(), /story was changed/);
});

test('done tickets, waiting tickets and tickets of others are left alone', () => {
  const item = agreed();
  const a = ticket(item, ['B-1']);
  const b = ticket(item, ['UI-1'], 'todo', { after: ['T1'] });
  assert.throws(() => m.setTicketState(item, b, 'doing'), /waits for T1/);
  finish(item, a);
  assert.throws(() => m.setTicketState(item, a, 'doing'), /gets a new ticket/);
  b.board = { other: 'x@y' };
  assert.throws(() => m.setTicketState(item, b, 'doing'), /taken by x@y/);
});

// ---------- texts and what is sent ----------

test('a ticket text carries what it covers, and can be read back', () => {
  const t = { covers: { 'B-1': 1, 'UI-1': 2 } };
  const body = '**Delivers:** a\n\n**Notes:** b';
  const text = m.ticketText(t, body);
  assert.equal(text, '**Delivers:** a\n\n**Covers:** B-1, UI-1 r2\n\n**Notes:** b');
  assert.deepEqual(m.readCovers(text), t.covers);
  assert.equal(m.withoutCovers(text), body);
});

test('the pull request text shows every point, and never more than Azure DevOps accepts', () => {
  const item = delivered();
  m.setResult(item, 'UI-1', { result: 'not-checked', how: 'no device', accepted: 'rare' });
  const text = m.prText(item, { pr: '## What and why\nx' });
  assert.match(text, /\| UI-1 \| Orders, none yet → text "No orders yet" \| not checked \| no device; accepted: rare \|/);
  item.board = { spec: { id: 7 } };
  assert.match(m.prText(item, { pr: 'x' }), /agreed points: #7\)[\s\S]*\| B-1 \| pass \| test \|/);
  const big = agreed(Array.from({ length: 60 }, (_, i) => `- B-${i + 1}: ${'word '.repeat(30)}`).join('\n'));
  big.board = { spec: { id: 7 } };
  finish(big, ticket(big, Object.keys(big.points)));
  for (const id of Object.keys(big.points)) m.setResult(big, id, { result: 'pass', how: 'a long explanation '.repeat(10) });
  m.setResult(big, 'B-9', { result: 'fail', how: 'x', accepted: 'later' });
  const short = m.prText(big, { pr: 'y'.repeat(2000) });
  assert.ok(short.length <= m.PR_LIMIT);
  assert.match(short, /\| B-9 \| fail/);
});

const sent = (item, docs) => { for (const [k, v] of Object.entries(docs)) { const t = item.tickets.find((x) => x.key === k); if (t) t.board = { id: 50, is: t.state, title: t.title, sent: m.hash(m.ticketText(t, v)), after: [...t.after] }; } };
const ops = (item, docs) => m.pending(item, docs).map((o) => o.op);

test('an assumption is marked in the pull request, and there is room for the number of a new spec', () => {
  const item = agreed();
  assert.match(m.prText(item, { pr: 'Why' }), /\| D-2 \| \(assumed\) Closed orders/);
  item.board = {};
  item.tickets.push({ key: 'T1', title: 'x', covers: {}, after: [], state: 'todo' });
  const before = m.prLimit(item);
  item.board.spec = { id: 123456789 };
  assert.ok(m.prLimit(item) - before >= ' (agreed points: #123456789)'.length);
});

test('after a change, the next step follows from what has to be built again', () => {
  const small = agreed();
  m.buildAsOnePiece(small);
  Object.assign(small.tickets[0], { state: 'done' });
  small.stage = 'build';
  m.applyAgreement(small, TEXT.replace('then it is shown', 'then it is bold'), { because: 'x' });
  assert.match(m.nextStep(small, { story: 's', agreement: 'a' }), /confirm the agreement, then: stage build$/);
});

test('text in angle brackets is still there in the pull request', () => {
  const item = agreed(TEXT.replace('then it is shown', 'then it shows <half-year start> and `<b>`'));
  item.board = { spec: undefined };
  assert.match(m.prText(item, { pr: 'Why' }), /&lt;half-year start> and `<b>`/);
});

test('nothing waits without a board, and a plan waits only once it is approved', () => {
  const item = agreed();
  const docs = { agreement: TEXT, T1: 'a' };
  ticket(item, ['B-1']);
  item.stage = 'plan';
  assert.deepEqual(ops(item, docs), []);
  item.board = { id: 1, is: 'todo', want: 'doing' };
  assert.deepEqual(ops(item, docs), ['state-story']);
  item.stage = 'build';
  item.tickets[0].state = 'doing';
  assert.deepEqual(ops(item, docs), ['state-story', 'create-spec', 'create-ticket', 'state-ticket']);
});

test('while an agreed point is not built, the open pull request is a draft', () => {
  const item = delivered();
  const docs = { agreement: TEXT, pr: 'x', T1: 'a', T2: 'b' };
  item.board = { id: 1, is: 'doing', want: 'doing', mine: true, spec: { id: 7, sent: m.hash(TEXT) } };
  sent(item, docs);
  item.pr = { id: 9, draft: false, sent: m.hash(m.prText(item, docs)) };
  assert.deepEqual(ops(item, docs), []);

  docs.agreement = m.applyAgreement(item, change(TEXT, 'it is shown', 'x'), { because: 'review' }).text;
  m.confirm(item);
  ticket(item, ['B-1'], 'doing');
  docs.T3 = 'c';
  item.stage = 'build';
  assert.deepEqual(ops(item, docs), ['update-spec', 'change', 'create-ticket', 'state-ticket', 'pr-draft']);

  item.changes[0].sent = true;
  item.board.spec.sent = m.hash(docs.agreement);
  finish(item, item.tickets[2]);
  sent(item, docs);
  Object.assign(item.pr, { draft: true, held: true });
  assert.deepEqual(ops(item, docs), []);
  pass(item, 'B-1');
  item.stage = 'deliver';
  assert.deepEqual(ops(item, docs), ['pr-update', 'pr-ready']);
});

test('a ticket that is open again during deliver is the next step, and a draft of somebody else is named', () => {
  const item = delivered();
  item.board = { id: 1, is: 'doing', want: 'doing', mine: true };
  const docs = { story: 's', agreement: TEXT, pr: 'x' };
  assert.match(m.nextStep(item, docs), /raise the pull request/);
  item.tickets[0].state = 'doing';
  assert.match(m.nextStep(item, docs), /continue T1/);
  item.tickets[0].board = { id: 5, other: 'ana@example.test' };
  assert.match(m.nextStep(item, docs), /taken/);
  item.tickets[0].state = 'done';
  item.pr = { id: 9, draft: true };
  assert.match(m.nextStep(item, docs), /is a draft/);
});

test('the question names what changes: the order of tickets and the title of the pull request', () => {
  const item = delivered();
  item.title = 'New name';
  const docs = { agreement: TEXT, pr: 'x', T1: 'a', T2: 'b' };
  item.board = { id: 1, is: 'doing', want: 'doing', mine: true };
  item.pr = { id: 9, draft: false, title: 'Old name #1', sent: 'old' };
  item.tickets[1].state = 'todo';
  item.tickets[1].after = ['T1'];
  item.tickets[1].board = { id: 6, after: [], title: item.tickets[1].title, is: 'todo' };
  const named = () => m.pending(item, docs).map((o) => o.label).join('; ');
  assert.match(named(), /the order of T2 \(after T1\)/);
  item.tickets[1].state = 'done';
  assert.match(named(), /the new text and title "New name #\d+" of pull request 9/);
});

test('a pull request is not raised before every point has a valid result', () => {
  const item = delivered();
  item.board = { id: 1, is: 'doing', want: 'doing', mine: true };
  const docs = { agreement: TEXT, pr: 'x', T1: 'a', T2: 'b' };
  assert.ok(ops(item, docs).includes('pr-create'));
  item.results['B-1'].rev = 0;
  assert.ok(!ops(item, docs).includes('pr-create'));
});

test('only publish and merge send something, and a mistyped option is refused', () => {
  for (const [words, yes] of [['publish 5', true], ['publish 5 --push', true], ['merge --strategy squash', true], ['publish 5 --preview', false], ['stage done', false], ['reply 3 --state fixed', false]]) {
    assert.equal(sends(parseFlowArgs(words.split(' '))), yes, words);
  }
  assert.throws(() => parseFlowArgs(['publish', '--previw']), /unknown option/);
});

// ---------- any order of events ----------

test('whatever happens on the way, done is reached, and never with something outdated', () => {
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const pick = (a) => a[rnd(a.length)];
  const write = (item, edit) => {
    const lines = Object.entries(item.points).map(([id, p]) => [id, p.withdrawn ? ' (withdrawn)' : '', p.text]);
    edit(lines);
    m.applyAgreement(item, lines.map(([id, flag, text]) => `- ${id}${flag}: ${text}`).join('\n'), { because: 'r' });
  };
  let n = 0;
  const disturb = (item) => pick([
    () => write(item, (l) => { pick(l)[2] = `text ${n++}`; }),
    () => write(item, (l) => { pick(l)[1] = ' (withdrawn)'; }),
    () => write(item, (l) => { l.push([`B-${l.length + 1}`, '', `new ${n++}`]); }),
    () => { if (['build', 'deliver'].includes(item.stage)) m.addFinding(item, { from: 'comment', text: 'x', touches: [pick(Object.keys(item.points))] }); },
    () => { item.storyChanged = true; },
    () => { if (item.stage === 'build') item.stage = 'plan'; },
  ])();
  const go = (item, stage) => { assert.deepEqual(m.blockers(item, stage), [], stage); item.stage = stage; };
  const forward = (item) => { // what the skills tell the agent to do next
    if (item.storyChanged) { delete item.storyChanged; return; }
    if (item.stage === 'shape') {
      for (const a of m.openAspects(item)) item.aspects[a].settled = true;
      if (!m.needed(item).length) write(item, (l) => l.push([`B-${l.length + 1}`, '', `new ${n++}`]));
      m.confirm(item);
      if (!m.active(item).length && rnd(3) === 0) { m.buildAsOnePiece(item); go(item, 'build'); } else go(item, 'plan');
    } else if (item.stage === 'plan') {
      if (m.uncovered(item).length) ticket(item, m.uncovered(item).slice(0, 1 + rnd(2))); else go(item, 'build');
    } else if (item.stage === 'build') {
      const [f] = m.openFindings(item);
      const t = m.nextTicket(item);
      if (f) m.closeFinding(item, f.id, { fixed: 'x' });
      else if (t && (t.state === 'todo' || t.again)) m.setTicketState(item, t, 'doing');
      else if (t) m.setTicketState(item, t, 'done');
      else if (m.uncovered(item).length) item.stage = 'plan';
      else go(item, 'deliver');
    } else if (m.unproven(item).length) m.setResult(item, m.unproven(item)[0], pick([{ result: 'pass', how: 'x' }, { result: 'pass', how: 'x' }, { result: 'fail', how: 'x' }, { result: 'fail', how: 'x', accepted: 'y' }]));
    else go(item, 'done');
  };
  for (let run = 0; run < 3000; run++) {
    const item = agreed('- B-1: a\n- B-2: b\n- UI-1: c');
    for (let k = rnd(10); k > 0; k--) { for (let j = rnd(8); j > 0 && item.stage !== 'done'; j--) forward(item); if (item.stage !== 'done') disturb(item); }
    for (let i = 0; item.stage !== 'done'; i++) { assert.ok(i < 300, `stuck: ${m.nextStep(item, { story: 'x', pr: 'x' })}`); forward(item); }
    for (const id of m.needed(item)) {
      const p = item.points[id];
      assert.ok(item.tickets.some((t) => t.state === 'done' && t.covers[id] === p.rev), 'built');
      assert.ok(item.results[id].rev === p.rev && item.results[id].at > (p.touched ?? 0), 'checked after the last change');
    }
    assert.deepEqual([m.openTickets(item), m.openFindings(item)], [[], []]);
  }
});
