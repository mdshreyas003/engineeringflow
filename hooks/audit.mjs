#!/usr/bin/env node
// PostToolUse audit log: one line per outward action (push, commit, Azure DevOps call).
// Secrets are redacted before writing. Log: $ENGINEERINGFLOW_AUDIT_DIR, else ~/.claude/engineeringflow.

import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const HELP = `Usage: node audit.mjs < hook-payload.json

Claude Code PostToolUse hook (matcher: Bash|PowerShell).
Reads the hook JSON on stdin. When the command is an outward action
(git push/commit, dev.azure.com, az repos|boards|devops, ado.mjs writes) it appends one line
  <UTC time>\\t<tool_name>\\t<cwd>\\t<command, redacted, max 300 chars>
to audit.log in $ENGINEERINGFLOW_AUDIT_DIR, else ~/.claude/engineeringflow.
Basic/Bearer credentials and any 40+ char token-like run are replaced by [REDACTED].
Exit 0 when logged or skipped; exit 1 if the payload or log cannot be read or written.`;

if (process.argv.includes('--help')) {
  console.log(HELP);
  process.exit(0);
}

function fail(message) {
  console.error(`engineeringflow audit: ${message}`);
  process.exit(1);
}

let payload;
try {
  payload = readFileSync(0, 'utf8');
} catch (err) {
  fail(`cannot read hook payload: ${err.message}`);
}

// Match per line, like grep did.
const outward = /git[^"]*(push|commit)|dev\.azure\.com|az (repos|boards|devops)|ado\.mjs[^"]*\s(create|update|comment|link|unlink|reply|thread-status|reviewer|attach|vote|complete)\b/i;
if (!payload.split('\n').some((line) => outward.test(line))) process.exit(0);

// First occurrence of a JSON string field, JSON escapes kept as-is.
function field(name) {
  const m = new RegExp(`"${name}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(payload);
  return m ? m[1] : '';
}

const tool = field('tool_name');
const cmd = field('command')
  // Backslash is in both classes, as it was in the original sed classes.
  .replace(/(Basic|Bearer)\s+[A-Za-z0-9+\\/=._-]+/g, '$1 [REDACTED]')
  .replace(/[A-Za-z0-9+\\/=_-]{40,}/g, '[REDACTED]')
  .replace(/[\n\r]/g, ' ')
  .slice(0, 300);
const cwd = field('cwd');
const time = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

const dir = process.env.ENGINEERINGFLOW_AUDIT_DIR || join(homedir(), '.claude', 'engineeringflow');
try {
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, 'audit.log'), `${time}\t${tool}\t${cwd}\t${cmd}\n`);
} catch (err) {
  fail(`cannot write ${join(dir, 'audit.log')}: ${err.message}`);
}

process.exit(0);
