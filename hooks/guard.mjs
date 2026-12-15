#!/usr/bin/env node
// PreToolUse guard for Bash/PowerShell commands.
// Turns the lifecycle's hard stops into a user confirmation prompt (ask),
// and refuses policy bypass outright (deny). Everything else passes untouched.
// Reads the hook JSON on stdin and matches on the raw payload, line by line.

import { readFileSync } from 'node:fs';

const HELP = `Usage: node guard.mjs < hook-payload.json

Claude Code PreToolUse hook (matcher: Bash|PowerShell).
Reads the hook JSON on stdin. Prints a permission decision when the command
  - sets bypassPolicy=true                       -> deny
  - force-pushes (--force, --force-with-lease, -f) -> ask
  - completes a PR or turns on auto-complete     -> ask
  - casts an approval vote (10 or 5) on a PR     -> ask
  - ado.mjs pr complete (unless --dry-run) / pr vote 10|5 -> ask
and prints nothing otherwise (the command proceeds).
Exit 0 on a decision or no decision; exit 1 if the payload cannot be read.`;

if (process.argv.includes('--help')) {
  console.log(HELP);
  process.exit(0);
}

let payload;
try {
  payload = readFileSync(0, 'utf8');
} catch (err) {
  console.error(`engineeringflow guard: cannot read hook payload: ${err.message}`);
  process.exit(1);
}

// Match per line, like grep did.
const lines = payload.split('\n');
const has = (re) => lines.some((line) => re.test(line));

function decide(decision, reason) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: decision,
      permissionDecisionReason: `engineeringflow guard: ${reason}`,
    },
  }) + '\n');
  process.exit(0);
}

// Never bypass branch policy: independent human review is the control.
if (has(/bypassPolicy[^a-z]{1,12}true/i)) {
  decide('deny', 'bypassPolicy=true would skip branch policy; get the approvals instead.');
}

// The plugin's own CLI: completing a PR or casting an approving vote.
if (has(/ado\.mjs[^|;&]*\spr\s+complete\b/) && !has(/--dry-run/)) {
  decide('ask', 'this completes/merges a PR. Confirm merge strategy and branch deletion.');
}
if (has(/ado\.mjs[^|;&]*\spr\s+vote\s+\d+\s+(10|5)\b/)) {
  decide('ask', "this casts an approval vote. It needs the user's explicit yes for this PR.");
}

// Force-push / history rewrite on a remote.
if (has(/git[^|;&]*push[^|;&]*(--force|--force-with-lease|\s-f(\s|\\|"|$))/)) {
  decide('ask', 'force-push rewrites remote history. Confirm branch and reason.');
}

// Completing a PR (REST status=completed, az --status completed) or turning on auto-complete.
if (has(/pullRequests|repos pr/i)) {
  if (has(/status[^a-z]{1,12}completed|auto-complete[^a-z]{1,12}true|autoCompleteSetBy/i)) {
    decide('ask', 'this completes/merges a PR. Confirm merge strategy and branch deletion.');
  }
  // Casting an approval vote on someone's behalf.
  if (has(/vote[^a-z0-9]{1,12}(10|5)([^0-9]|$)/)) {
    decide('ask', "this casts an approval vote. It needs the user's explicit yes for this PR.");
  }
}

process.exit(0);
