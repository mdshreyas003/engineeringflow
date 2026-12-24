#!/usr/bin/env node
// PreToolUse guard: nothing leaves the machine through git, Azure DevOps or gh until the developer says yes.
//   ask   every git push, every publish and merge of the flow, every other write (ado.mjs, az, REST, gh)
//   deny  bypassing branch policy, and a publish or merge that the question could not describe truthfully
//   pass  everything else, including --dry-run
// It reads the command as text (shell.mjs), so it stops accidents. It is not a sandbox against a hostile script.
// For publish and merge there is a second lock: the guard notes what its question showed, and the flow tool sends only that.

import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isRead, parseArgs } from '../tools/ado/lib.mjs';
import { parseFlowArgs, sends } from '../tools/flow/args.mjs';
import { program, readCommands } from './shell.mjs';

const HELP = `Usage: node guard.mjs < hook-payload.json

Claude Code PreToolUse hook for shell commands. Prints a permission decision:
  ask   git push in any form; flow.mjs publish and merge; ado.mjs, az repos|boards|pipelines|devops and REST calls that
        write to Azure DevOps; gh commands that write to GitHub
  deny  a pull request completed with branch policy bypassed; flow.mjs publish or merge together with other commands,
        because the question names what waits before the command runs
and nothing for reads, local commands and --dry-run. A payload or quoting it cannot read asks.`;

const ask = (reason) => ({ decision: 'ask', reason });
const deny = (reason) => ({ decision: 'deny', reason });
const BYPASS = 'this bypasses branch policy. Get the approvals instead.';

// ---------- variables that hold a program: $git = 'C:\...\git.exe', FLOW="node .../flow.mjs" ----------

function programVariables(commands) {
  const variables = new Map([['ado', ['node', 'ado.mjs']], ['flow', ['node', 'flow.mjs']], ['git', ['git']], ['az', ['az']], ['gh', ['gh']], ['node', ['node']]]);
  for (const words of commands) {
    const m = words.raw.match(/^\s*(?:(?:export|local|declare|readonly)\s+)?\$?(?:\w+:)?(\w+)\s*=\s*([\s\S]*)$/);
    if (!m) continue;
    const value = m[2].trim().replace(/^(['"])([\s\S]*)\1$/, '$2');
    const tool = value.match(/\b(ado|flow)\.mjs/i)?.[0].toLowerCase();
    if (tool) variables.set(m[1].toLowerCase(), /^\(?\s*node\b[^|;]*(ado|flow)\.mjs[\\'"\s)]*$/.test(value) ? ['node', tool] : [tool]);
    else if (/^(git|az|gh)\s/.test(value)) variables.set(m[1].toLowerCase(), value.split(/\s+/));
    else if (['git', 'az', 'gh', 'node'].includes(program(value))) variables.set(m[1].toLowerCase(), [program(value)]);
  }
  return variables;
}

const expand = (words, variables) => words.flatMap((w, i) => {
  if (i === 0 && words[1]?.startsWith('=')) return [w]; // $name = ...
  const name = w.match(/^\$\{?(?:\w+:)?(\w+)(?:\[@\])?\}?$/)?.[1];
  return (name && variables.get(name.toLowerCase())) || [w];
});

// ---------- what else a command does ----------

const SHOWS = /^(pwd|set|echo|printf|cat|head|tail|tee|grep|sort|true|write-host|write-output|out-string|out-host|select-object|select-string)$/;
const CHANGES_FOLDER = /^(cd|chdir|pushd|push-location|set-location|sl)$/;

// "A=1 B=2" or "$a = 'x'" and nothing more. "A=1 git commit" and "$out = git commit" run a command.
const ASSIGNS = /^\w+\+?=/;
const assignsOnly = (words) => words.every((w) => ASSIGNS.test(w)) || (program(words[0]) === 'export' && words.slice(1).every((w) => /^\w+(=|$)/.test(w)))
  || /^\s*[$[][^\s=]*\s*=\s*['"$[(@\d]/.test(words.raw);

const GIT_READS = /^(status|log|diff|show|rev-parse|rev-list|branch|remote|fetch|config)$/;

// The folder that "words" runs in when nothing else in the whole command changes something first, or null. A publish or merge
// is checked again by the flow tool itself ("checked"), so there only what surely changes something counts.
function folderOf(words, all, cwd, checked = false) {
  let dir = cwd;
  let before = true;
  for (const other of all) {
    if (/(^|[\s;(])(export\s+|\$env:)?(ENGINEERINGFLOW|ADO)_\w+\s*=/i.test(other.raw)) return null; // another board or workspace
    if (other === words) { before = false; continue; }
    if (assignsOnly(other)) continue;
    const name = program(other[0] ?? '');
    if (SHOWS.test(name)) continue;
    if (CHANGES_FOLDER.test(name)) {
      if (!before) continue;
      if (other.piped || all.some((c) => c.some((w) => w.includes('()')))) return null; // it may count only inside a subshell
      const path = other.slice(1).filter((w) => !/^-(path|literalpath)$/i.test(w));
      if (path.length !== 1 || /[$~*]|\(\)/.test(path[0])) return null;
      dir = resolve(dir, path[0].replace(/^\/([a-z])(?=\/|$)/i, process.platform === 'win32' ? '$1:' : '/$1'));
      if (!existsSync(dir)) return null;
      continue;
    }
    const flow = ownTool(other, 'flow.mjs');
    if (!flow) {
      const git = other.findIndex((w) => program(w) === 'git');
      if (!checked || (git >= 0 && !GIT_READS.test(other.slice(git + 1).find((w) => !w.startsWith('-')) ?? ''))) return null;
      continue;
    }
    try {
      const { command, args } = parseFlowArgs(flow);
      if (!['status', 'list', 'read'].includes(command) && !(command === 'publish' && args.preview)) return null;
    } catch { return null; }
  }
  return dir;
}

// ---------- git push ----------

const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env']);

function checkGit(words, whole, all, describe) {
  if (/^(echo|printf|write-host|write-output)$/i.test(words[0])) return null;
  for (let at = 0; at < words.length; at++) {
    if (program(words[at]) !== 'git') continue;
    let i = at + 1;
    while (words[i]?.startsWith('-')) i += GIT_VALUE_OPTIONS.has(words[i]) ? 2 : 1;
    if (['subtree', 'lfs'].includes(words[i]) && words[i + 1] === 'push') i++;
    // git @options, git "${options[@]}"
    const splat = /^[@$]/.test(words[i] ?? '') && /['"(]push\b/.test(whole);
    if (!splat && !['push', 'send-pack'].includes(words[i]?.split(/[\s,]/)[0])) continue;
    const rest = words.slice(i + 1);
    const flag = (long, short) => rest.some((w) => long.some((l) => w === l || w.startsWith(`${l}=`))
      || new RegExp(`^-[a-zA-Z]{0,4}${short}[a-zA-Z]{0,4}$`).test(w));
    if (flag(['--dry-run', '--help'], 'n') || rest.includes('-h')) continue;
    if (flag(['--force', '--force-with-lease', '--mirror'], 'f') || rest.some((w) => w.startsWith('+'))) {
      return ask('this force-push rewrites history on the remote. Confirm the branch and the reason.');
    }
    if (flag(['--delete', '--prune'], 'd') || rest.some((w) => /^:./.test(w))) {
      return ask('this deletes a branch on the remote. Confirm which one.');
    }
    const dir = describe && i === at + 1 && at === 0 ? folderOf(words, all, describe.cwd) : null;
    return ask((dir && describe.push(rest, dir)) || 'this pushes commits to the remote. Confirm the branch and the commits.');
  }
  return null;
}

// ---------- the plugin's own tools ----------

// Start-Process has options of its own between the words, so what it starts can't always be read.
function checkStart(words, whole) {
  if (!/^(start-process|saps|start)$/.test(program(words[0] ?? ''))) return null;
  return (/\bgit\b/i.test(whole) && /\bpush\b/i.test(whole)) || /\bado\.mjs\b|\b(az|gh)(\.cmd|\.exe)?\b/i.test(whole)
    ? ask('this starts a program that may push or write to a server. Confirm what is sent.') : null;
}

// The words after "flow.mjs" when it is run, as "flow.mjs ..." or "node [options] flow.mjs ...", not just named, as in "git add".
function ownTool(words, name) {
  const runs = (x) => /^(node|bun|deno|tsx)$/.test(program(x)) || /^(\$|\(\)$)/.test(x); // or a variable that may hold one of them
  const at = words.findIndex((w, i) => program(w) === name && (i === 0 || words.slice(0, i).some(runs)));
  if (at < 0) return null;
  const rest = words.slice(at + 1);
  const redirect = (w) => /^(\d|&|\*)*[<>]/.test(w);
  return rest.filter((w, i) => !redirect(w) && !(w === '*' && redirect(rest[i + 1] ?? '')) && !/^(\d|&|\*)*[<>]+$/.test(rest[i - 1] ?? ''));
}

const unclear = (words) => words.some((w) => /[$@]|\(\)/.test(w)); // the shell still fills something in

// "describe" looks up what waits, so that the question names it. That is only true if nothing else happens first.
function checkFlow(words, all, describe) {
  const rest = ownTool(words, 'flow.mjs');
  if (!rest) return null;
  let call;
  try { call = parseFlowArgs(rest); } catch { return null; } // the flow tool refuses it too, and whatever it was not asked about
  if (!sends(call)) return null;
  const dir = unclear(call.args._) ? null : folderOf(words, all, describe?.cwd ?? '.', true);
  if (dir === null) return deny(`${call.command} runs as a command of its own, with the number written out and no variables set in front, so that the developer approves exactly what waits.`);
  const what = describe ? describe.flow(call, dir) : `this sends to Azure DevOps (${call.command}). Confirm what is sent.`;
  return what.refused ? deny(what.refused) : ask(what);
}

function checkAdo(words) {
  const rest = ownTool(words, 'ado.mjs');
  if (!rest) return null;
  let args;
  try { args = parseArgs(rest); } catch {
    // ado.mjs refuses the same arguments and sends nothing, unless the shell still fills something in.
    return unclear(rest) ? ask('this may write to Azure DevOps. Confirm what is sent.') : null;
  }
  if (!args._.length || args.help || args['dry-run'] || isRead(args._)) return null;
  const [command, sub, pr, value] = args._;
  if (command === 'pr' && sub === 'complete') return ask(`this merges pull request ${pr}. Confirm the merge strategy and that its source branch goes away.`);
  if (command === 'pr' && sub === 'vote') return ask(`this casts your vote (${value}) on pull request ${pr}. It needs your own yes for this PR.`);
  return ask(`this writes to Azure DevOps (${command === 'pr' ? `pr ${sub}` : command}). Confirm what is sent.`);
}

// ---------- az ----------

function checkAz(words) {
  const at = words.findIndex((w) => program(w) === 'az');
  if (at < 0) return null;
  const rest = words.slice(at + 1);
  const end = rest.findIndex((w) => w.startsWith('-'));
  const path = end < 0 ? rest : rest.slice(0, end);
  if (!['repos', 'boards', 'pipelines', 'devops', 'artifacts'].includes(path[0])) return null;
  const option = (name) => {
    const i = rest.findIndex((w) => w === name || w.startsWith(`${name}=`));
    return i < 0 ? null : rest[i].split('=')[1] ?? rest[i + 1] ?? '';
  };
  if (rest.includes('--help') || rest.includes('-h')) return null;
  const bypass = option('--bypass-policy');
  if (bypass !== null && !/^false$/i.test(bypass)) return deny(BYPASS);
  if (path[1] === 'invoke') return /^(get)?$/i.test(option('--http-method') ?? '') ? null : ask('this writes to Azure DevOps. Confirm what is sent.');
  if (path.some((w) => /^(show|list|query|search|download|login|logout|configure|checkout)(-|$)/.test(w))) return null;
  if (path.includes('set-vote')) return ask('this casts your vote on a pull request. It needs your own yes for this PR.');
  if (/^completed$/i.test(option('--status') ?? '') || /^(true)?$/i.test(option('--auto-complete') ?? 'no')) {
    return ask('this completes a pull request. Confirm the merge strategy and that its source branch goes away.');
  }
  return ask(`this writes to Azure DevOps (az ${path.join(' ')}). Confirm what is sent.`);
}

// ---------- gh ----------

const GH_READS = /^(list|view|status|diff|checks|checkout|watch|download|clone|browse|search|develop|verify|token|login|logout|refresh|setup-git|switch)$/;
function checkGh(words) {
  const at = words.findIndex((w) => program(w) === 'gh');
  if (at < 0 || /^(echo|printf|write-host|write-output)$/i.test(words[0])) return null;
  const rest = words.slice(at + 1);
  if (rest.includes('--help') || rest.includes('-h')) return null;
  const [topic, action] = rest;
  if (topic === 'api') {
    const i = rest.findIndex((w) => /^(-X|--method)/.test(w));
    const method = i < 0 ? '' : (rest[i].replace(/^(-X|--method)=?/, '') || rest[i + 1] || '');
    if (/^(get|head)$/i.test(method)) return null;
    if (!method && !rest.some((w) => /^(-f|-F|--field|--raw-field|--input)/.test(w))) return null;
    return ask('this calls the GitHub API with a write method. Confirm what is sent.');
  }
  if (!['pr', 'issue', 'release', 'repo', 'gist', 'workflow', 'run', 'label', 'secret', 'variable', 'cache', 'project', 'ruleset'].includes(topic)) return null;
  if (!action || GH_READS.test(action)) return null;
  if (topic === 'pr' && action === 'merge') return rest.includes('--admin') ? deny(BYPASS) : ask('this merges a pull request. Confirm which one and the merge strategy.');
  return ask(`this writes to GitHub (gh ${topic} ${action}). Confirm what is sent.`);
}

// ---------- REST ----------

const ADO_URL = /dev\.azure\.com|\.visualstudio\.com|_apis\/|\/pullRequests\//i;
const WRITE_IN_CODE = /method['"]?\s*[:=]\s*['"]?(POST|PUT|PATCH|DELETE)\b|\.(post|put|patch|delete)\s*\(|\brequest\s*\(\s*['"](POST|PUT|PATCH|DELETE)\b|\bRequest\s*\([^)]{0,300}\bdata\s*=/i;
const HTTP_IN_CODE = /\b(fetch|axios|https?|requests|urllib|httpx|session|client)\b/i;

// The HTTP method of a curl, wget, irm, iwr or az rest call; "?" when a variable decides.
function httpMethod(words) {
  const at = words.findIndex((w, i) => /^(curl|wget|irm|iwr|invoke-restmethod|invoke-webrequest)$/.test(program(w)) || (program(w) === 'az' && words[i + 1] === 'rest'));
  if (at < 0) return null;
  const tool = program(words[at]);
  const rest = words.slice(at + 1);
  const pattern = { curl: /^(?:-[a-zA-Z]*X|--request)(?:=|$|(?=[A-Z]))/, wget: /^--method(?:=|$)/, az: /^(?:-m|--method)(?:=|$)/ }[tool] ?? /^-me\w*(?::|$)/i;
  const i = rest.findIndex((w) => pattern.test(w));
  if (i >= 0) {
    const value = rest[i].replace(pattern, '') || rest[i + 1] || '';
    return /^\w+$/.test(value) ? value.toUpperCase() : '?';
  }
  if (tool === 'curl' && !rest.some((w) => /^(-[a-zA-Z]*G|--get)$/.test(w)) && rest.some((w) => /^(-[a-zA-Z]*[dFT]$|-[sSfkLiv]*[dFT]|--data|--form|--json|--upload-file)/.test(w))) return 'POST';
  if (tool === 'wget' && rest.some((w) => /^--post-(data|file)/.test(w))) return 'POST';
  return rest.some((w) => /^@\w/.test(w)) ? '?' : 'GET'; // irm @params
}

function checkRest(words, whole) {
  const method = httpMethod(words);
  if (!method || ['GET', 'HEAD', 'OPTIONS'].includes(method)) return null;
  const call = words.join(' ');
  if (method === '?' && !/\b(POST|PUT|PATCH|DELETE)\b/i.test(whole)) return null;
  if (/_apis\/wit\/(wiql|workitemsbatch)\b/i.test(call)) return null; // queries that use POST
  const literal = words.some((w) => /^(--url=)?https?:\/\/[^$/\s]/.test(w)) || ADO_URL.test(call);
  if (/bypassPolicy[^a-z]{1,12}true/i.test(whole) && (!literal || ADO_URL.test(call))) return deny(BYPASS);
  return ADO_URL.test(literal ? call : whole) ? ask('this calls the Azure DevOps API with a write method. Confirm what is sent.') : null;
}

function checkCode(code, whole) {
  if (/^(-\S+\s+)*\$\w+$/.test(code.trim())) code = whole; // python -c $script
  if (/(subprocess|exec\w*|spawn\w*|os\.system)\W[^\n]{0,80}\bgit['",\s]+push\b/.test(code)) return ask('this script pushes commits to the remote. Confirm the branch and the commits.');
  if (!WRITE_IN_CODE.test(code) || !HTTP_IN_CODE.test(code) || !ADO_URL.test(whole)) return null;
  if (/bypassPolicy[^a-z]{1,12}true/i.test(code)) return deny(BYPASS);
  return ask('this script calls the Azure DevOps API with a write method. Confirm what is sent.');
}

// ---------- decision ----------

// "describe" is { cwd, push(words, folder), flow(call, folder) }; without it the questions are general.
export function classify(command, tool = 'Bash', describe = undefined) {
  let read;
  try { read = readCommands(command, /powershell/i.test(tool)); } catch {
    return /\bgit\b[^\n]*\bpush\b|(ado|flow)\.mjs|\baz\s+(repos|boards|pipelines|devops)\b|\bgh\s+(pr|issue|api|release)\b/.test(command) || (ADO_URL.test(command) && /\b(POST|PUT|PATCH|DELETE)\b/i.test(command))
      ? ask('this command may push or write to Azure DevOps, and its quoting could not be read. Confirm it.') : null;
  }
  const variables = programVariables(read.commands);
  const all = read.commands.map((c) => Object.assign(expand(c, variables), { raw: c.raw ?? '', piped: c.piped }));
  const found = all.flatMap((words) => {
    return [checkStart(words, command), checkGit(words, command, all, describe), checkFlow(words, all, describe), checkAdo(words), checkAz(words), checkGh(words), checkRest(words, command)];
  });
  found.push(...read.code.map((code) => checkCode(code, command)));
  const denied = found.find((f) => f?.decision === 'deny');
  if (denied) return denied;
  const reasons = [...new Set(found.filter(Boolean).map((f) => f.reason))]; // one question for everything the command does
  return reasons.length ? ask(reasons.join(' Also: ')) : null;
}

// What a push, publish or merge would send right now, in plain words. Null when that can't be said.
async function describer(cwd) {
  let store;
  let board;
  try { [store, board] = await Promise.all([import('../tools/flow/store.mjs'), import('../tools/flow/board.mjs')]); } catch { return undefined; }
  const attempt = (work) => { try { return work(); } catch { return null; } };
  // The developer approves texts, so the question shows them. Only very long ones are cut, and it says so.
  const texts = (ops) => {
    let left = 9_000;
    return ops.filter((o) => o.text).map((o) => {
      const shown = o.text.slice(0, Math.max(0, Math.min(5000, left)));
      left -= shown.length;
      return `\n\n=== ${o.label}\n${shown}${shown.length < o.text.length ? `\n[${o.text.length - shown.length} more characters are not shown here. Ask for them before you say yes.]` : ''}`;
    }).join('');
  };
  const count = (commits) => `${commits.commits ?? 'new'} commit(s) on ${commits.branch}`;
  return {
    cwd,
    push: (words, dir) => attempt(() => {
      const repo = store.openRepo(dir);
      const [remote = 'origin', branch = repo.branch, ...more] = words.filter((w) => !/^(-u|--set-upstream|-q|--quiet|\d*[<>].*)$/.test(w));
      const commits = store.toPush(repo, store.readConfig(repo));
      if (more.length || remote !== 'origin' || ![repo.branch, 'HEAD'].includes(branch) || !commits?.commits) return null;
      const subjects = store.git(dir, 'log', '--format=%s', '-5', `-${Math.min(5, commits.commits)}`).split('\n').map((s) => `"${s}"`);
      return `this pushes ${count(commits)}: ${subjects.join(', ')}${commits.commits > 5 ? ', ...' : ''}.`;
    }),
    flow: ({ command, args }, dir) => {
      try { return about({ command, args }, dir); } catch (err) { return { refused: err.message.replaceAll(store.root(), '<workspace>') }; }
    },
  };

  function about({ command, args }, dir) {
    const { item, repo, ops } = store.describePending(dir, args._[0]);
    const config = store.readConfig(repo);
    const shown = (question) => { store.note(repo, item, store.fingerprint(repo, item, ops, command, args)); return question; };
    const name = `work item ${item.id} "${item.title}"`;
    const labels = ops.map((o) => o.label);
    if (command === 'merge') {
      const why = board.mergeBlockers(repo, config, item, ops);
      if (why.length) return { refused: `not merged: ${why.join('; ')}.` };
      if (!board.MERGES.includes(args.strategy)) return { refused: `the developer chooses the merge strategy first: --strategy ${board.MERGES.join('|')}.` };
      return shown(`this merges pull request ${item.pr?.id ?? '?'} (${args.strategy}), deletes its branch on the server, and finishes ${name} on the board.${labels.length ? ` Before that it sends: ${labels.join('; ')}.${texts(ops)}` : ''}`);
    }
    let commits;
    try { commits = board.outgoing(repo, config, item, ops, args); } catch (err) { return { refused: err.message }; }
    const parts = [commits && count(commits), ...labels].filter(Boolean);
    return parts.length ? shown(`for ${name}, this sends: ${parts.join('; ')}.${texts(ops)}`) : { refused: 'nothing waits to be sent.' };
  }
}

async function main() {
  if (process.argv.includes('--help')) return void console.log(HELP);
  let result;
  try {
    const payload = JSON.parse(readFileSync(0, 'utf8'));
    const command = String(payload.tool_input?.command ?? '');
    const own = (/flow/i.test(command) && /publish|merge/.test(command)) || /\bgit\b[^\n]*\bpush\b/.test(command);
    result = classify(command, payload.tool_name, own ? await describer(payload.cwd ?? process.cwd()) : undefined);
  } catch (err) {
    result = ask(`could not read this command (${err.message}). Confirm it yourself.`);
  }
  if (!result) return;
  console.log(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: result.decision,
      permissionDecisionReason: `engineeringflow guard: ${result.reason}`,
    },
  }));
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) await main();
