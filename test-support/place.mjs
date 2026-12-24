// A repo with a remote and a workspace of its own, for the tests that go the whole way on the command line.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { run as runFlow } from '../tools/flow/flow.mjs';

export const FLOW = fileURLToPath(new URL('../tools/flow/flow.mjs', import.meta.url));
const GUARD = fileURLToPath(new URL('../hooks/guard.mjs', import.meta.url));
const dirs = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 3 }); });

export function run(file, args, { cwd, env, input = '' }) {
  return new Promise((done) => {
    const p = spawn(process.execPath, [file, ...args], { cwd, env: { ...process.env, ...env } });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => done({ code, out: out.trim(), err: err.trim() }));
    p.stdin.end(input);
  });
}

// A repo with a remote, a workspace of its own, and flow("words", "text on standard input").
export function place(extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'flow-'));
  dirs.push(dir);
  const repo = join(dir, 'shop');
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', join(dir, 'shop.git')]);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  for (const [k, v] of [['user.name', 'Dev'], ['user.email', 'dev@example.test'], ['commit.gpgsign', 'false']]) git('config', k, v);
  git('remote', 'add', 'origin', join(dir, 'shop.git'));
  const commit = (name) => { writeFileSync(join(repo, name), name); git('add', '.'); git('commit', '-qm', name); };
  commit('README.md');
  git('push', '-q', '-u', 'origin', 'main');
  const env = { ENGINEERINGFLOW_WORKSPACE: join(dir, 'workspace'), ADO_ORG: '', ADO_PROJECT: '', ADO_REPO: '', AZURE_DEVOPS_EXT_PAT: '', AZURE_DEVOPS_PAT: '', CLAUDECODE: '', ...extra };
  const raw = (words, input = '') => { Object.assign(process.env, env); return runFlow(words.match(/"[^"]*"|\S+/g).map((w) => w.replace(/^"|"$/g, '')), { cwd: repo, text: () => input }); };
  const flow = async (words, input) => { const r = await raw(words, input); assert.equal(r.code, 0, `${words}: ${r.err}`); return r.out; };
  const refused = async (words, pattern, input) => { const r = await raw(words, input); assert.equal(r.code, 1, `${words} was accepted: ${r.out}`); assert.match(r.err, pattern); return r.err; };
  const guard = async (command) => { const r = await run(GUARD, [], { cwd: repo, env, input: JSON.stringify({ tool_name: 'Bash', cwd: repo, tool_input: { command } }) }); return r.out ? JSON.parse(r.out).hookSpecificOutput : null; };
  return { dir, repo, env, git, commit, flow, refused, guard };
}

export const SPEC = '# Orders\n**Goal:** see open orders only\n\n## Behaviour\n- B-1: Given a closed order, when the list opens, then it is hidden\n\n## UI\n| Point | Where and when | What the user sees or does |\n|---|---|---|\n| UI-1 | Orders, none | text "No orders yet" |';
export const LEVELS = 'aspects concepts=known domain=known behaviour=known ui=known architecture=none';
