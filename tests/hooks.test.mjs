// Replays real commands from the PR 10117 run (plus hard-stop cases) through the hooks.
// Usage: node --test .claude/plugins/engineeringflow/tests/   -> exit 0 when all pass.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const guard = join(here, '..', 'hooks', 'guard.mjs');
const audit = join(here, '..', 'hooks', 'audit.mjs');

// `command` is already JSON-escaped, exactly as it sits inside the hook payload.
const payload = (tool, command) =>
  `{"session_id":"t","cwd":"D:\\\\repo","hook_event_name":"PreToolUse","tool_name":"${tool}","tool_input":{"command":"${command}"}}`;

function run(script, input, env = {}) {
  const r = spawnSync(process.execPath, [script], { input, encoding: 'utf8', env: { ...process.env, ...env } });
  assert.equal(r.status, 0, `exit ${r.status}: ${r.stderr}`);
  return r.stdout;
}

function decision(tool, command) {
  const out = run(guard, payload(tool, command));
  if (out === '') return 'allow';
  return JSON.parse(out).hookSpecificOutput.permissionDecision;
}

const cases = [
  // Allowed: the everyday actions of the review loop.
  ['allow', 'normal push of work branch', 'Bash', String.raw`git push -u origin HEAD`],
  ['allow', 'reply in PR thread', 'PowerShell', String.raw`Invoke-RestMethod -Method Post -Uri https://dev.azure.com/o/p/_apis/git/repositories/r/pullRequests/10117/threads/103503/comments -Body (@{content=\"fixed in 5faef032\"} | ConvertTo-Json)`],
  ['allow', 'set thread status fixed', 'PowerShell', String.raw`Invoke-RestMethod -Method Patch -Uri https://dev.azure.com/o/p/_apis/git/repositories/r/pullRequests/10117/threads/103503 -Body (@{status=\"fixed\"} | ConvertTo-Json)`],
  ['allow', 'PR description refresh', 'PowerShell', String.raw`Invoke-RestMethod -Method Patch -Uri .../pullRequests/10117?api-version=7.1 -Body (@{description=\"...\"} | ConvertTo-Json)`],
  ['allow', 'git commit mentioning -f in text', 'Bash', String.raw`git commit -m \"Fix plot -fit #84283\"`],

  // Ask: hard stops.
  ['ask', 'force push', 'Bash', String.raw`git push --force origin wi/84283`],
  ['ask', 'force push short flag', 'Bash', String.raw`git push -f origin wi/84283`],
  ['ask', 'force-with-lease', 'Bash', String.raw`git push --force-with-lease`],
  ['ask', 'complete PR over REST', 'PowerShell', String.raw`Invoke-RestMethod -Method Patch -Uri .../pullRequests/10117 -Body (@{status=\"completed\"} | ConvertTo-Json)`],
  ['ask', 'complete PR with JSON literal', 'PowerShell', String.raw`Invoke-RestMethod -Method Patch -Uri .../pullRequests/10117 -Body \"{\\\"status\\\":\\\"completed\\\"}\"`],
  ['ask', 'az complete PR', 'Bash', String.raw`az repos pr update --id 10117 --status completed`],
  ['ask', 'az auto-complete', 'Bash', String.raw`az repos pr update --id 10117 --auto-complete true`],

  // The plugin's own CLI.
  ['allow', 'ado.mjs pr reply', 'Bash', String.raw`node \"x/tools/ado/ado.mjs\" pr reply 10117 3 --text \"done\"`],
  ['allow', 'ado.mjs pr complete dry-run', 'Bash', String.raw`node x/tools/ado/ado.mjs pr complete 10117 --merge squash --dry-run`],
  ['allow', 'ado.mjs waiting-for-author vote', 'Bash', String.raw`node x/tools/ado/ado.mjs pr vote 10117 -5`],
  ['ask', 'ado.mjs pr complete', 'Bash', String.raw`node \"x/tools/ado/ado.mjs\" pr complete 10117 --merge squash`],
  ['ask', 'ado.mjs approve vote', 'PowerShell', String.raw`node x/tools/ado/ado.mjs pr vote 10117 10`],
  ['ask', 'cast approval vote', 'PowerShell', String.raw`Invoke-RestMethod -Method Put -Uri .../pullRequests/10117/reviewers/abc -Body (@{vote=10} | ConvertTo-Json)`],

  // Deny: policy bypass.
  ['deny', 'bypass policy', 'PowerShell', String.raw`Invoke-RestMethod -Method Patch -Uri .../pullRequests/10117 -Body (@{status=\"completed\";completionOptions=@{bypassPolicy=$true}} | ConvertTo-Json)`],
  ['deny', 'bypass policy JSON', 'PowerShell', String.raw`-Body \"{\\\"completionOptions\\\":{\\\"bypassPolicy\\\":true}}\" -Uri .../pullRequests/1`],
];

for (const [expected, label, tool, command] of cases) {
  test(`guard ${expected}: ${label}`, () => {
    assert.equal(decision(tool, command), expected);
  });
}

test('guard decision is valid hook JSON', () => {
  const out = JSON.parse(run(guard, payload('Bash', 'git push --force')));
  assert.deepEqual(out, {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'ask',
      permissionDecisionReason: 'engineeringflow guard: force-push rewrites remote history. Confirm branch and reason.',
    },
  });
});

// Audit: logs outward actions, redacts secrets, skips local ones.
test('audit logs outward actions, skips build, redacts secrets', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'engineeringflow-audit-'));
  try {
    const env = { ENGINEERINGFLOW_AUDIT_DIR: tmp };
    run(audit, payload('Bash', String.raw`git push -u origin HEAD`), env);
    run(audit, payload('PowerShell', String.raw`curl -H \"Authorization: Basic OjEyMzQ1Njc4OTBhYmNkZWZnaGlqa2xtbm9wcXJzdHV2d3h5eg==\" https://dev.azure.com/o`), env);
    run(audit, payload('Bash', String.raw`dotnet build DDQM.sln`), env);
    run(audit, payload('Bash', String.raw`node x/tools/ado/ado.mjs show 5`), env);
    run(audit, payload('Bash', String.raw`node x/tools/ado/ado.mjs update 5 --state Done`), env);

    const log = readFileSync(join(tmp, 'audit.log'), 'utf8');
    const lines = log.split('\n').filter(Boolean);
    assert.equal(lines.length, 3, 'expected 3 lines: push, curl, the ado update; not the build or the ado read');
    assert.ok(!log.includes('OjEyMzQ1'), 'audit leaked a secret');

    const [time, tool, cwd, cmd] = lines[0].split('\t');
    assert.match(time, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    assert.equal(tool, 'Bash');
    assert.equal(cwd, String.raw`D:\\repo`);
    assert.equal(cmd, 'git push -u origin HEAD');
    assert.match(lines[1], /Basic \[REDACTED\]/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('hooks answer --help', () => {
  for (const script of [guard, audit]) {
    const r = spawnSync(process.execPath, [script, '--help'], { encoding: 'utf8' });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /^Usage:/);
  }
});
