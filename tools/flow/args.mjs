// The words of a flow command. Shared with the guard hook, so that both read a command the same way.

const VALUES = new Set(['title', 'explained', 'covers', 'after', 'state', 'how', 'accepted', 'because', 'wording', 'from', 'thread',
  'touches', 'fixed', 'declined', 'strategy', 'ticket-type', 'base', 'take', 'file']);
const SWITCHES = new Set(['help', 'preview', 'push', 'claim', 'drop']);
const SENDS = new Set(['publish', 'merge']); // the only commands that send something

export function parseFlowArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--') || a === '--') {
      if (/^-[a-z]/i.test(a)) throw new Error(`unknown option ${a}; options start with --`);
      args._.push(a);
      continue;
    }
    const eq = a.indexOf('=');
    const key = eq > 0 ? a.slice(2, eq) : a.slice(2);
    if (SWITCHES.has(key) && eq < 0) { args[key] = true; continue; }
    if (!VALUES.has(key)) throw new Error(`unknown option --${key}; see --help`);
    const value = eq > 0 ? a.slice(eq + 1) : argv[++i];
    if (value === undefined || (eq < 0 && /^--[a-z][\w-]*$/i.test(value))) throw new Error(`--${key} needs a value`);
    if (key === 'state' && /[:=]/.test(value)) (args.states ??= []).push(value); // connect --state "Task:doing=In Dev", repeatable
    else args[key] = value;
  }
  return { command: args._.shift(), args };
}

export const sends = ({ command, args }) => SENDS.has(command) && !args.preview && !args.help;
