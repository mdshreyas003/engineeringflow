// A small stand-in for Azure DevOps: work items, comments, pull requests and review threads, kept in memory.
// The tests use it. To try the flow by hand: node test-support/fake-azure.mjs [port] [bare repo], then set the variables it prints.

import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

const STATES = {
  'User Story': [['New', 'Proposed'], ['Active', 'InProgress'], ['Resolved', 'Resolved'], ['Closed', 'Completed'], ['Removed', 'Removed']],
  Bug: [['New', 'Proposed'], ['Active', 'InProgress'], ['Resolved', 'Resolved'], ['Closed', 'Completed']],
  Task: [['To Do', 'Proposed'], ['In Progress', 'InProgress'], ['Done', 'Completed'], ['Removed', 'Removed']],
};
const ME = { displayName: 'Dev', uniqueName: 'dev@example.test' };

export async function startFake({ port = 0, onMerge } = {}) {
  const db = { items: new Map(), comments: new Map(), prs: new Map(), writes: [], policies: [{ type: 'Build', blocking: true, status: 'approved' }], remote: null, fail: null };
  let next = 100;
  let org;

  const link = (from, rel, to) => from.relations.push({ rel, url: `${org}/_apis/wit/workItems/${to}` });
  const add = (type, title, fields = {}) => {
    const w = { id: next++, rev: 1, relations: [], fields: { 'System.WorkItemType': type, 'System.Title': title, 'System.State': STATES[type][0][0], 'System.AreaPath': 'P', 'System.IterationPath': 'P', 'System.TeamProject': 'P', ...fields } };
    db.items.set(w.id, w);
    db.comments.set(w.id, []);
    return w;
  };
  const patch = (w, ops) => {
    for (const { op, path, value } of ops) {
      if (op === 'test') { if (value !== w.rev) throw new Error('the revision does not match'); continue; }
      if (path.startsWith('/fields/')) {
        const name = path.slice(8);
        if (name === 'System.State' && !STATES[w.fields['System.WorkItemType']].some(([s]) => s === value)) throw new Error(`"${value}" is not a state of ${w.fields['System.WorkItemType']}`);
        if (value === '') delete w.fields[name];
        else w.fields[name] = name === 'System.AssignedTo' ? { displayName: value, uniqueName: value } : value;
      } else if (op === 'remove') w.relations.splice(Number(path.split('/').pop()), 1);
      else if (value.rel === 'ArtifactLink') {
        w.relations.push(value);
        const p = db.prs.get(Number(value.url.split('%2F').pop()));
        (p.workItemRefs ??= []).push({ id: String(w.id) });
      } else {
        w.relations.push(value);
        const other = db.items.get(Number(value.url.split('/').pop()));
        if (!other) throw new Error('the linked work item does not exist');
        const back = value.rel.endsWith('Reverse') ? value.rel.replace('Reverse', 'Forward') : value.rel.replace('Forward', 'Reverse');
        link(other, back, w.id);
      }
    }
    w.rev++;
    return w;
  };
  const head = (p) => { // the commit that the branch has on the remote right now
    if (db.remote && p.status === 'active') p.lastMergeSourceCommit = { commitId: execFileSync('git', ['-C', db.remote, 'rev-parse', p.sourceRefName], { encoding: 'utf8' }).trim() };
    return p;
  };
  const prOf = (path) => head(db.prs.get(Number(path.match(/\/pullRequests\/(\d+)/i)[1])));

  function answer(method, path, q, body) {
    let m;
    if (path === '/_apis/connectionData') return { authenticatedUser: { id: 'me', providerDisplayName: ME.displayName, properties: { Account: { $value: ME.uniqueName } } } };
    if (path.startsWith('/_apis/projects/')) return { name: 'P' };
    if ((m = path.match(/\/workitemtypes\/([^/]+)\/states$/))) return { value: (STATES[m[1]] ?? []).map(([name, category]) => ({ name, category })) };
    if (path === '/_apis/wit/wiql') return { workItems: [...db.items.values()].filter((w) => w.fields['System.AssignedTo']?.uniqueName === ME.uniqueName && !/^(Done|Closed|Resolved|Removed)$/.test(w.fields['System.State'])).map((w) => ({ id: w.id })) }; // answers only "mine"
    if (path === '/_apis/wit/workitems' && method === 'GET') return { value: q.get('ids').split(',').map((id) => db.items.get(Number(id)) ?? null) };
    if ((m = path.match(/\/wit\/workitems\/\$(.+)$/))) return patch(add(m[1], ''), body);
    if ((m = path.match(/\/wit\/workitems\/(\d+)$/)) && method === 'PATCH') return patch(db.items.get(Number(m[1])), body);
    if ((m = path.match(/\/wit\/workItems\/(\d+)\/comments$/))) {
      const all = db.comments.get(Number(m[1]));
      if (method === 'GET') return { comments: all.slice().reverse() };
      all.push({ id: next++, text: body.text, createdBy: ME, createdDate: new Date().toISOString() });
      return all.at(-1);
    }
    if (path.endsWith('/policy/evaluations')) return { value: db.policies.map((p) => ({ configuration: { type: { displayName: p.type }, isBlocking: p.blocking }, status: p.status })) };
    if (/\/pullrequests$/i.test(path)) {
      if (method === 'GET') return { value: [...db.prs.values()].filter((p) => p.status === 'active' && (!q.get('searchCriteria.sourceRefName') || p.sourceRefName === q.get('searchCriteria.sourceRefName'))) };
      const p = { pullRequestId: next++, status: 'active', mergeStatus: 'succeeded', reviewers: [], createdBy: ME, threads: [], repository: { id: 'rid', project: { id: 'pid' } }, lastMergeSourceCommit: { commitId: 'abc' }, ...body };
      db.prs.set(p.pullRequestId, p);
      return head(p);
    }
    if (/\/pullRequests\/\d+\/workitems$/i.test(path)) return { value: prOf(path).workItemRefs ?? [] };
    if (/\/pullRequests\/\d+\/threads$/i.test(path)) return { value: prOf(path).threads };
    if ((m = path.match(/\/threads\/(\d+)(\/comments)?$/))) {
      const th = prOf(path).threads.find((x) => x.id === Number(m[1]));
      if (!m[2]) { th.status = body.status; return th; }
      th.comments.push({ id: th.comments.length + 1, commentType: 'text', content: body.content, author: ME });
      return th.comments.at(-1);
    }
    if (/\/pullRequests\/\d+$/i.test(path)) {
      const p = prOf(path);
      if (method === 'PATCH') {
        if (body.status === 'completed' && p.isDraft) throw new Error('a draft cannot be completed');
        if (body.status === 'completed' && body.lastMergeSourceCommit?.commitId !== p.lastMergeSourceCommit.commitId) throw new Error('the source branch was modified');
        if (body.description?.length > 4000) throw new Error('the description is too long');
        Object.assign(p, body);
        if (body.status === 'completed') onMerge?.(p);
      }
      return p;
    }
    if (/\/repositories\/[^/]+$/.test(path)) return { defaultBranch: 'refs/heads/main' };
    return null;
  }

  const server = createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      const path = decodeURIComponent(url.pathname).replace(/^\/P(?=\/)/, '');
      let status = 200;
      let out;
      try {
        const body = raw ? JSON.parse(raw) : undefined;
        if (path.startsWith('/test/')) out = control(path.slice(6), body);
        else {
          if (db.fail?.(req.method, path)) { db.fail = null; throw Object.assign(new Error('the server is busy'), { status: 503 }); }
          out = answer(req.method, path, url.searchParams, body);
          if (req.method !== 'GET') db.writes.push(`${req.method} ${path}`);
        }
        if (!out) { status = 404; out = { message: `the stand-in does not know ${req.method} ${path}` }; }
      } catch (err) { status = err.status ?? 400; out = { message: err.message }; }
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(out));
    });
  });

  // What other people do.
  const others = {
    add,
    comment: (id, text, by = 'Reviewer') => db.comments.get(id).push({ id: next++, text, createdBy: { displayName: by }, createdDate: new Date().toISOString() }),
    thread: (pr, content, file) => { const th = { id: next++, status: 'active', threadContext: file ? { filePath: file, rightFileStart: { line: 1 } } : null, comments: [{ id: 1, commentType: 'text', content, author: { displayName: 'Reviewer' } }] }; db.prs.get(pr).threads.push(th); return th; },
  };
  const control = (what, body) => {
    if (what === 'thread') return others.thread(body.pr, body.text, body.file);
    if (what === 'comment') return { count: others.comment(body.id, body.text) };
    if (what === 'state') return { items: [...db.items.values()], comments: Object.fromEntries(db.comments), prs: [...db.prs.values()], writes: db.writes };
    if (what === 'add') return add(body.type, body.title, body.fields);
    return null;
  };

  server.keepAliveTimeout = 120_000; // a busy computer must not find its connection closed
  await new Promise((done) => { server.listen(port, '127.0.0.1', done); });
  org = `http://127.0.0.1:${server.address().port}`;
  const env = { ADO_ORG: org, ADO_PROJECT: 'P', ADO_REPO: 'R', AZURE_DEVOPS_PAT: 'not-a-real-token' };
  return { db, env, ...others, stop: () => new Promise((done) => { server.close(done); server.closeAllConnections?.(); }) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const fake = await startFake({ port: Number(process.argv[2]) || 0 });
  fake.db.remote = process.argv[3] ?? null;
  const story = fake.add('User Story', 'Hide closed orders', { 'System.Description': '<p>As a planner I want to see only open orders.</p>' });
  console.log(Object.entries(fake.env).map(([k, v]) => `${k}=${v}`).join('\n'));
  console.log(`Work item ${story.id} is there. Stop with Ctrl+C.`);
}
