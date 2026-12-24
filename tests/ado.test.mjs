// node --test tests/
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as lib from '../tools/ado/lib.mjs';
import {
  LINKS, htmlToText, mdToHtml, mergeTags, parseArgs, parseFieldArg, parseRemote, relationOp, summarize,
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

test('parseArgs refuses mistyped options and a swallowed --dry-run', () => {
  assert.throws(() => parseArgs(['pr', 'complete', '5', '--merge', 'squash', '--dryrun']), /unknown option --dryrun/);
  assert.throws(() => parseArgs(['update', '5', '--title', '--dry-run']), /--title needs a value/);
  assert.throws(() => parseArgs(['update', '5', '--title', '--dryrun']), /--title needs a value/);
  assert.throws(() => parseArgs(['pr', 'complete', '7', '-dry-run']), /unknown option -dry-run/);
  assert.equal(parseArgs(['--title=--dry-run']).title, '--dry-run');
  assert.deepEqual(parseArgs(['pr', 'vote', '7', '-10'])._, ['pr', 'vote', '7', '-10']);
});

test('isRead: every command and pr subcommand is classified on purpose', async () => {
  const { commands } = await import('../tools/ado/ado.mjs');
  const { prCommands } = await import('../tools/ado/pr.mjs');
  const reads = (names, prefix) => names.filter((n) => lib.isRead([...prefix, n])).sort();
  assert.deepEqual(reads(Object.keys(commands), []), ['check', 'comments', 'me', 'mine', 'query', 'show', 'pr'].sort());
  assert.deepEqual(reads(Object.keys(prCommands), ['pr']), ['checks', 'list', 'show', 'threads']);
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

test('Markdown survives being stored on the board and read back', () => {
  const md = [
    '## Decisions', '', 'Use **one** *queue*, see `a < b`.', '',
    '- [Pick the queue](https://dev.azure.com/o/p/_workitems/edit/12): X', '- plain', '',
    '1. As a user', '2. As an admin', '', '- [ ] open', '- [x] done', '',
    '```', 'if (a < b) {', '  c("**x**");', '}', '```', '',
    '| Id | Result |', '|---|---|', '| UI-1 | text "No orders" |', '| UI-2 |  |', '', '![proof](https://x/1.png)',
  ].join('\n');
  assert.equal(htmlToText(mdToHtml(md)), md);
});

test('htmlToText reads what people type in the board editor', () => {
  assert.equal(htmlToText('<div>One<br>two</div><div><b>Note:</b> see <a href="https://x/y">https://x/y</a></div><ul><li><div>a</div></li><li>b</li></ul>'),
    'One\ntwo\n**Note:** see https://x/y\n\n- a\n- b');
});

test('a list below an item stays below it, and a wrapped line stays with its item', () => {
  assert.equal(htmlToText('<ul><li>B-1: hidden<ul><li>but not for admins</li></ul></li><li>B-2: b</li></ul>'), '- B-1: hidden\n  - but not for admins\n- B-2: b');
  assert.equal(htmlToText('<ol><li>one</li><li>two<br>more</li></ol>'), '1. one\n2. two\n  more');
  assert.equal(htmlToText(mdToHtml('- B-1: when it opens,\nthen it is hidden\n- B-2: b')), '- B-1: when it opens, then it is hidden\n- B-2: b');
  assert.equal(htmlToText(mdToHtml('see *.txt and *.md')), 'see *.txt and *.md');
});

test('htmlToText round-trips the shape', () => {
  assert.equal(htmlToText('<h2>Title</h2><ul><li>a &amp; b</li><li>c</li></ul>'), '## Title\n\n- a & b\n- c');
});

test('mergeTags adds, removes, dedupes case-insensitively', () => {
  assert.equal(mergeTags('draft; Foo', ['planned', 'foo'], ['draft']), 'Foo; planned');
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

// ---------- pull request writes, against a fake API ----------

const target = { org: 'https://dev.azure.com/O', project: 'P', repository: 'R' };
const writes = {
  create: ['--source', 'wi/1-x', '--title', 'T', '--description', 'D', '--work-item', '1', '--reviewer', 'a@b'],
  update: ['7', '--description', 'D'],
  comment: ['7', '--text', 'hi'],
  reply: ['7', '3', '--text', 'hi'],
  'thread-status': ['7', '3', 'fixed'],
  reviewer: ['7', '--reviewer', 'a@b'],
  attach: ['7', fileURLToPath(import.meta.url)],
  vote: ['7', '10'],
  complete: ['7', '--merge', 'squash'],
};

async function runPr(sub, argv) {
  const { prCommands } = await import('../tools/ado/pr.mjs');
  const sent = [];
  const printed = [];
  const api = async (t, path, { method = 'GET', body } = {}) => {
    if (method !== 'GET') sent.push({ method, path, body });
    if (path.includes('/identities')) return { value: [{ id: 'guid' }] };
    return { id: 1, pullRequestId: 7, defaultBranch: 'refs/heads/develop', lastMergeSourceCommit: { commitId: 'abc' } };
  };
  await prCommands[sub](target, parseArgs(['pr', sub, ...argv]), {
    api, print: (v) => printed.push(v), whoami: async () => ({ id: 'me' }), readRaw: (args, name) => args[name],
  });
  return { sent, printed };
}

test('pr: the write list covers every subcommand that is not a read', async () => {
  const { prCommands } = await import('../tools/ado/pr.mjs');
  assert.deepEqual(Object.keys(writes).sort(), Object.keys(prCommands).filter((s) => !lib.isRead(['pr', s])).sort());
});

for (const [sub, argv] of Object.entries(writes)) {
  test(`pr ${sub}: --dry-run sends nothing, without it one request goes out`, async () => {
    const dry = await runPr(sub, [...argv, '--dry-run']);
    assert.deepEqual(dry.sent, []);
    assert.equal(dry.printed[0].dryRun, true);
    assert.equal((await runPr(sub, argv)).sent.length, 1);
  });
}

test('pr create targets the default branch of the repository unless told otherwise', async () => {
  assert.equal((await runPr('create', writes.create)).sent[0].body.targetRefName, 'refs/heads/develop');
  assert.equal((await runPr('create', [...writes.create, '--target', 'main'])).sent[0].body.targetRefName, 'refs/heads/main');
});

test('pr refuses a description Azure DevOps would reject', async () => {
  await assert.rejects(runPr('update', ['7', '--description', 'x'.repeat(4001)]), /4001 characters/);
});

test('pr reviewer adds several people and prints one answer', async () => {
  const run = await runPr('reviewer', ['7', '--reviewer', 'a@b', '--reviewer', 'c@d']);
  assert.equal(run.sent.length, 2);
  assert.deepEqual(run.printed, [{ pr: 7, added: ['a@b', 'c@d'] }]);
});

test('completing a pull request leaves the state of its work items to the developer', async () => {
  assert.equal((await runPr('complete', writes.complete)).sent[0].body.completionOptions.transitionWorkItems, false);
});

