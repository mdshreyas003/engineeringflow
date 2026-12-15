// Pull request commands for ado.mjs. Each takes (target, args, deps) so this module has no
// network code of its own: deps = { api, print, whoami, readRaw } from ado.mjs.

import { readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { summarizePr, summarizeThread } from './lib.mjs';

export const PR_HELP = `Usage: node <plugin>/tools/ado/ado.mjs pr <subcommand> [args] [options]

Read
  list [--status active|completed|abandoned|all] [--mine] [--search <text>] [--top N]
  show <pr>                   Status, branches, reviewers and votes, linked work items.
  checks <pr>                 Branch policy evaluations (build, reviewers, work items, ...).
  threads <pr> [--all]        Review threads, active ones only unless --all. System threads skipped.

Write
  create --source <branch> [--target main] --title <t> [--description <md> | --description-file <path|->]
         [--work-item <id>]... [--reviewer <email>]... [--draft]
  update <pr> [--title <t>] [--description <md> | --description-file <path|->] [--publish]
  comment <pr> (--text <md> | --file <path|->)        New top-level thread.
  reply <pr> <thread> (--text <md> | --file <path|->)  Reply in a thread.
  thread-status <pr> <thread> <active|fixed|wontFix|closed|byDesign|pending>
  reviewer <pr> --reviewer <email>...                 Add optional reviewers.
  attach <pr> <file>          Upload a file (e.g. a screenshot); prints its URL for ![](url).

Gated (the plugin's guard hook asks the user first)
  vote <pr> <10|5|0|-5|-10>   Cast the signed-in user's vote (10 approve, 5 approve with suggestions).
  complete <pr> --merge <squash|noFastForward|rebase|rebaseMerge> [--keep-branch]
                              Complete (merge) the PR and transition its work items.

The repository comes from the git remote, or --repo / ADO_REPO. Text is Markdown, sent as-is.`;

const STATUSES = ['active', 'fixed', 'wontFix', 'closed', 'byDesign', 'pending'];
const MERGES = ['squash', 'noFastForward', 'rebase', 'rebaseMerge'];
const VOTES = [10, 5, 0, -5, -10];

const repoPath = (t) => {
  if (!t.repository) throw new Error('no repository: run inside an Azure DevOps clone or pass --repo');
  return `/_apis/git/repositories/${encodeURIComponent(t.repository)}`;
};
const prPath = (t, pr) => `${repoPath(t)}/pullRequests/${pr}`;
const branchRef = (b) => (b.startsWith('refs/') ? b : `refs/heads/${b}`);

function prId(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new Error(`expected a pull request id, got "${value ?? ''}"`);
  return id;
}

function text(args, readRaw, usage) {
  const t = readRaw({ ...args, description: args.text, 'description-file': args.file }, 'description');
  if (!t) throw new Error(usage);
  return t;
}

async function identityId(t, api, email) {
  const org = t.org.split('/').pop();
  const r = await api(t, `/_apis/identities?searchFilter=General&filterValue=${encodeURIComponent(email)}&queryMembership=None`,
    { base: `https://vssps.dev.azure.com/${org}` });
  const id = r.value?.[0]?.id;
  if (!id) throw new Error(`no Azure DevOps identity for "${email}"`);
  return id;
}

export const prCommands = {
  async list(t, args, { api, print, whoami }) {
    const status = args.status ?? 'active';
    const top = Math.max(1, Math.min(500, Number(args.top) || 50));
    let q = `?searchCriteria.status=${encodeURIComponent(status)}&$top=${top}`;
    if (args.mine) q += `&searchCriteria.creatorId=${(await whoami(t)).id}`;
    const r = await api(t, `${repoPath(t)}/pullrequests${q}`, { project: true });
    let prs = (r.value ?? []).map((p) => summarizePr(p, t));
    if (args.search) {
      const s = String(args.search).toLowerCase();
      prs = prs.filter((p) => `${p.title} ${p.source}`.toLowerCase().includes(s));
    }
    print(prs);
  },

  async show(t, args, { api, print }) {
    const pr = prId(args._[2]);
    const p = await api(t, prPath(t, pr), { project: true });
    const wi = await api(t, `${prPath(t, pr)}/workitems`, { project: true }).catch(() => ({ value: [] }));
    print({ ...summarizePr(p, t), description: p.description ?? '', workItems: (wi.value ?? []).map((w) => Number(w.id)) });
  },

  async checks(t, args, { api, print }) {
    const pr = prId(args._[2]);
    const p = await api(t, prPath(t, pr), { project: true });
    const artifact = `vstfs:///CodeReview/CodeReviewId/${p.repository.project.id}/${pr}`;
    const r = await api(t, `/_apis/policy/evaluations?artifactId=${encodeURIComponent(artifact)}`, { project: true, version: '7.1-preview.1' });
    print((r.value ?? []).map((e) => ({
      policy: e.configuration?.type?.displayName,
      blocking: e.configuration?.isBlocking ?? false,
      status: e.status,
      build: e.context?.buildId ?? undefined,
    })));
  },

  async threads(t, args, { api, print }) {
    const pr = prId(args._[2]);
    const r = await api(t, `${prPath(t, pr)}/threads`, { project: true });
    print((r.value ?? []).map(summarizeThread).filter((th) => th && (args.all || th.status === 'active')));
  },

  async create(t, args, { api, print, readRaw }) {
    if (!args.source || !args.title) throw new Error('pr create needs --source and --title');
    const body = {
      sourceRefName: branchRef(args.source),
      targetRefName: branchRef(args.target ?? 'main'),
      title: args.title,
      description: readRaw(args, 'description') ?? '',
      isDraft: Boolean(args.draft),
      workItemRefs: (args['work-item'] ?? []).map((id) => ({ id: String(Number(id)) })),
    };
    const reviewers = [];
    for (const email of args.reviewer ?? []) reviewers.push({ id: await identityId(t, api, email) });
    if (reviewers.length) body.reviewers = reviewers;
    if (args['dry-run']) return print({ dryRun: true, body });
    print(summarizePr(await api(t, `${repoPath(t)}/pullrequests`, { method: 'POST', body, project: true }), t));
  },

  async update(t, args, { api, print, readRaw }) {
    const pr = prId(args._[2]);
    const body = {};
    if (args.title !== undefined) body.title = args.title;
    const description = readRaw(args, 'description');
    if (description !== undefined) body.description = description;
    if (args.publish) body.isDraft = false;
    if (!Object.keys(body).length) throw new Error('nothing to change: pass --title, --description[-file] or --publish');
    if (args['dry-run']) return print({ dryRun: true, body });
    print(summarizePr(await api(t, prPath(t, pr), { method: 'PATCH', body, project: true }), t));
  },

  async comment(t, args, { api, print, readRaw }) {
    const pr = prId(args._[2]);
    const content = text(args, readRaw, 'usage: pr comment <pr> --text <md> | --file <path|->');
    const body = { comments: [{ parentCommentId: 0, content, commentType: 1 }], status: 'active' };
    const r = await api(t, `${prPath(t, pr)}/threads`, { method: 'POST', body, project: true });
    print({ pr, thread: r.id });
  },

  async reply(t, args, { api, print, readRaw }) {
    const pr = prId(args._[2]);
    const thread = prId(args._[3]);
    const content = text(args, readRaw, 'usage: pr reply <pr> <thread> --text <md> | --file <path|->');
    const r = await api(t, `${prPath(t, pr)}/threads/${thread}/comments`,
      { method: 'POST', body: { content, parentCommentId: 1, commentType: 1 }, project: true });
    print({ pr, thread, comment: r.id });
  },

  async 'thread-status'(t, args, { api, print }) {
    const pr = prId(args._[2]);
    const thread = prId(args._[3]);
    const status = args._[4];
    if (!STATUSES.includes(status)) throw new Error(`status must be one of: ${STATUSES.join(', ')}`);
    await api(t, `${prPath(t, pr)}/threads/${thread}`, { method: 'PATCH', body: { status }, project: true });
    print({ pr, thread, status });
  },

  async reviewer(t, args, { api, print }) {
    const pr = prId(args._[2]);
    if (!args.reviewer?.length) throw new Error('usage: pr reviewer <pr> --reviewer <email>...');
    const added = [];
    for (const email of args.reviewer) {
      const id = await identityId(t, api, email);
      await api(t, `${prPath(t, pr)}/reviewers/${id}`, { method: 'PUT', body: { vote: 0, isRequired: false }, project: true });
      added.push(email);
    }
    print({ pr, added });
  },

  async attach(t, args, { api, print }) {
    const pr = prId(args._[2]);
    const file = args._[3];
    if (!file) throw new Error('usage: pr attach <pr> <file>');
    const name = encodeURIComponent(basename(file));
    const r = await api(t, `${prPath(t, pr)}/attachments/${name}`,
      { method: 'POST', raw: readFileSync(resolve(file)), contentType: 'application/octet-stream', project: true });
    print({ pr, url: r.url });
  },

  async vote(t, args, { api, print, whoami }) {
    const pr = prId(args._[2]);
    const vote = Number(args._[3]);
    if (!VOTES.includes(vote)) throw new Error(`vote must be one of: ${VOTES.join(', ')}`);
    const me = await whoami(t);
    await api(t, `${prPath(t, pr)}/reviewers/${me.id}`, { method: 'PUT', body: { vote }, project: true });
    print({ pr, vote, by: me.email || me.name });
  },

  async complete(t, args, { api, print }) {
    const pr = prId(args._[2]);
    if (!MERGES.includes(args.merge)) throw new Error(`--merge must be one of: ${MERGES.join(', ')}`);
    const p = await api(t, prPath(t, pr), { project: true });
    const body = {
      status: 'completed',
      lastMergeSourceCommit: { commitId: p.lastMergeSourceCommit.commitId },
      completionOptions: { mergeStrategy: args.merge, deleteSourceBranch: !args['keep-branch'], transitionWorkItems: true },
    };
    if (args['dry-run']) return print({ dryRun: true, body });
    print(summarizePr(await api(t, prPath(t, pr), { method: 'PATCH', body, project: true }), t));
  },
};
