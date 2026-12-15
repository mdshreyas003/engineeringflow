// node --test .claude/plugins/engineeringflow/tests/
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as lib from '../tools/ado/lib.mjs';
import {
  LINKS, frontier, htmlToText, mdToHtml, mergeTags, parseArgs, parseFieldArg, parseRemote, relationOp, summarize,
} from '../tools/ado/lib.mjs';

test('parseArgs: values, repeats, booleans, = form', () => {
  const a = parseArgs(['create', '--type', 'Task', '--title=Do it', '--blocked-by', '1', '--blocked-by', '2', '--dry-run']);
  assert.deepEqual(a._, ['create']);
  assert.equal(a.type, 'Task');
  assert.equal(a.title, 'Do it');
  assert.deepEqual(a['blocked-by'], ['1', '2']);
  assert.equal(a['dry-run'], true);
  assert.throws(() => parseArgs(['--title']), /needs a value/);
  assert.throws(() => parseArgs(['--md=yes']), /takes no value/);
});

test('parseFieldArg resolves aliases and keeps = in values', () => {
  assert.deepEqual(parseFieldArg('effort=3'), ['Microsoft.VSTS.Scheduling.Effort', '3']);
  assert.deepEqual(parseFieldArg('Custom.X=a=b'), ['Custom.X', 'a=b']);
  assert.throws(() => parseFieldArg('nope'), /Name=value/);
});

test('parseRemote: https with user, ssh, visualstudio', () => {
  const want = { organization: 'https://dev.azure.com/Org', project: 'My Proj', repository: 'Repo' };
  assert.deepEqual(parseRemote('https://me@dev.azure.com/Org/My%20Proj/_git/Repo'), want);
  assert.deepEqual(parseRemote('git@ssh.dev.azure.com:v3/Org/My%20Proj/Repo'), want);
  assert.deepEqual(parseRemote('https://Org.visualstudio.com/DefaultCollection/My%20Proj/_git/Repo'), want);
  assert.equal(parseRemote('https://github.com/a/b.git'), null);
});

test('mdToHtml: headings, lists, tasks, code, inline', () => {
  const html = mdToHtml([
    '## Problem', '', 'Users **cannot** see `x` <yet>.', '',
    '1. As a user', '2. As an admin', '', '- [ ] open', '- [x] done', '', '```', 'a < b', '```',
  ].join('\n'));
  assert.match(html, /<h2>Problem<\/h2>/);
  assert.match(html, /<p>Users <strong>cannot<\/strong> see <code>x<\/code> &lt;yet&gt;\.<\/p>/);
  assert.match(html, /<ol>\n<li>As a user<\/li>\n<li>As an admin<\/li>\n<\/ol>/);
  assert.match(html, /<li>☐ open<\/li>\n<li>☑ done<\/li>/);
  assert.match(html, /<pre><code>a &lt; b<\/code><\/pre>/);
});

test('mdToHtml leaves snake_case and ids alone', () => {
  assert.equal(mdToHtml('use machine_type_id and 2*3*4'), '<p>use machine_type_id and 2*3*4</p>');
});

test('htmlToText round-trips the shape', () => {
  assert.equal(htmlToText('<h2>Title</h2><ul><li>a &amp; b</li><li>c</li></ul>'), '## Title\n- a & b\n- c');
});

test('mergeTags adds, removes, dedupes case-insensitively', () => {
  assert.equal(mergeTags('needs-triage; Foo', ['ready-for-agent', 'foo'], ['needs-triage']), 'Foo; ready-for-agent');
  assert.equal(mergeTags('', ['a, b']), 'a; b');
});

test('relationOp builds a link patch and rejects bad input', () => {
  assert.deepEqual(relationOp('https://dev.azure.com/Org/', 'blocked-by', '7'), {
    op: 'add', path: '/relations/-',
    value: { rel: 'System.LinkTypes.Dependency-Reverse', url: 'https://dev.azure.com/Org/_apis/wit/workItems/7' },
  });
  assert.throws(() => relationOp('o', 'nope', 1), /unknown link/);
  assert.throws(() => relationOp('o', 'parent', 'x'), /work item id/);
});

const rel = (name, id) => ({ rel: LINKS[name], url: `https://x/_apis/wit/workItems/${id}` });
const item = (id, state, relations = [], assigned) => ({
  id, relations, fields: { 'System.State': state, 'System.Title': `t${id}`, 'System.AssignedTo': assigned },
});

test('summarize names links', () => {
  const s = summarize(item(5, 'To Do', [rel('parent', 1), rel('blocked-by', 3)]), 'https://dev.azure.com/O', 'P');
  assert.deepEqual(s.links, { parent: [1], 'blocked-by': [3] });
  assert.equal(s.url, 'https://dev.azure.com/O/P/_workitems/edit/5');
});

test('frontier: ready only when unassigned and every blocker done', () => {
  const children = [
    item(10, 'To Do'),
    item(11, 'To Do', [rel('blocked-by', 10)]),
    item(12, 'To Do', [rel('blocked-by', 9)]),
    item(13, 'In Progress', [], { uniqueName: 'a@b' }),
    item(14, 'Done'),
  ];
  const states = new Map([[10, 'To Do'], [9, 'Removed']]);
  const f = frontier(children, states);
  assert.deepEqual(f.map((c) => [c.id, c.ready, c.openBlockers]), [
    [10, true, []], [11, false, [10]], [12, true, []], [13, false, []],
  ]);
});

test('summarizePr: refs, votes, url', () => {
  const { summarizePr } = lib;
  const s = summarizePr({
    pullRequestId: 7, title: 'T', status: 'active', sourceRefName: 'refs/heads/wi/1-x', targetRefName: 'refs/heads/main',
    reviewers: [{ uniqueName: 'a@b', vote: 10 }, { displayName: 'B', vote: -5, isRequired: true }],
  }, { org: 'https://dev.azure.com/O', project: 'P', repository: 'R' });
  assert.equal(s.source, 'wi/1-x');
  assert.deepEqual(s.reviewers.map((r) => r.verdict), ['approved', 'waiting for author']);
  assert.equal(s.url, 'https://dev.azure.com/O/P/_git/R/pullrequest/7');
});

test('summarizeThread drops system comments and system-only threads', () => {
  const { summarizeThread } = lib;
  assert.equal(summarizeThread({ id: 1, comments: [{ commentType: 'system', content: 'x' }] }), null);
  const th = summarizeThread({
    id: 2, status: 'active', threadContext: { filePath: '/a.cs', rightFileStart: { line: 4 } },
    comments: [{ id: 1, commentType: 'text', content: 'why?', author: { displayName: 'R' } }, { id: 2, commentType: 'system', content: 'x' }],
  });
  assert.deepEqual([th.file, th.line, th.comments.length, th.comments[0].text], ['/a.cs', 4, 1, 'why?']);
});
