// Reads a Bash or PowerShell command as text and lists every simple command in it, as words without their quotes.
// Commands inside $(...), (...), {...}, backticks and "$(...)" are listed too; in the outer command they become "()".

export const program = (word) => word.split(/[\\/]/).pop().replace(/\.(exe|cmd|bat)$/i, '').toLowerCase();

const SHELLS = new Set(['bash', 'sh', 'zsh', 'pwsh', 'powershell', 'cmd']);
const INTERPRETERS = new Set(['node', 'python', 'python3', 'py']);

// Returns { commands, code }: code is program text for node or python. Throws when a quote never closes.
export function readCommands(text, powershell = false) {
  const commands = [];
  const code = [];
  const escape = powershell ? '`' : '\\';
  let heredocs = [];
  let i = 0;
  let math = 0; // inside (( )), where << is a shift and not a heredoc

  // One list of commands, up to its closing character or the end of the text.
  function list(closer) {
    let words = [];
    let word = null;
    let start = i;
    const add = (s) => { word = (word ?? '') + s; };
    const endWord = () => { if (word !== null) words.push(word); word = null; };
    const endCommand = () => {
      endWord();
      if (words.length) commands.push(Object.assign(words, { raw: text.slice(start, i), piped: text[i] === '|' && text[i + 1] !== '|' }));
      words = [];
      start = i + 1;
    };
    const group = (close, skip) => {
      i += skip;
      const double = close === ')' && text[i] === '(' ? 1 : 0;
      math += double;
      list(close);
      math -= double;
      add('()');
    };

    while (i < text.length) {
      const c = text[i];
      const next = text[i + 1];
      if (c === closer) { endCommand(); i++; return; }
      if (c === '#' && word === null) { while (i < text.length && text[i] !== '\n') i++; continue; }
      if (powershell && c === '<' && next === '#') { i = until('#>', i); continue; }
      if (powershell && c === '@' && (next === "'" || next === '"') && /^\r?\n/.test(text.slice(i + 2, i + 4))) {
        const end = until(`\n${next}@`, i);
        add(text.slice(i + 3, end - 3));
        i = end;
      } else if (c === "'") {
        const ansi = !powershell && word?.endsWith('$');
        for (i++, add(''); text[i] !== "'"; i++) {
          if (i >= text.length) throw new Error('a quote never closes');
          if (ansi && text[i] === '\\') i++;
          add(text[i] ?? '');
        }
        i++;
      } else if (c === '"') {
        i++; add('');
        while (text[i] !== '"') {
          if (i >= text.length) throw new Error('a quote never closes');
          if (text[i] === '$' && text[i + 1] === '(') group(')', 2);
          else if (!powershell && text[i] === '`') group('`', 1);
          else if (text[i] === escape && (powershell || /["\\$`\n]/.test(text[i + 1] ?? ''))) { add(text[i + 1] ?? ''); i += 2; }
          else add(text[i++]);
        }
        i++;
      } else if (c === escape) { // before a line break it joins the lines
        const newline = text.slice(i + 1).match(/^\r?\n/)?.[0];
        if (!newline) add(next ?? '');
        i += 1 + (newline?.length ?? 1);
      } else if (c === '$' && next === '(') group(')', 2);
      else if (c === '$' && next === '{') { const end = until('}', i); add(text.slice(i, end)); i = end; }
      else if (c === '(') group(')', 1);
      else if (c === '`') group('`', 1);
      else if (c === '{') {
        const literal = word !== null && text.slice(i, i + 200).match(/^\{[^\s{}]*\}/)?.[0]; // HEAD@{1}, a{b,c}
        if (literal) { add(literal); i += literal.length; } else group('}', 1);
      } else if (!powershell && text.startsWith('<<<', i)) { endWord(); i += 3; }
      else if (powershell && c === '=' && /* $name=command */ /^\$[\w:]+$/.test(word ?? '')) { endWord(); add(c); endWord(); i++; }
      else if (!powershell && !math && c === '<' && next === '<') {
        const m = text.slice(i, i + 200).match(/^<<-?[ \t]*(['"\\]?)([\w-]+)\1?/);
        if (m) heredocs.push({ tag: m[2], from: commands.length });
        endWord();
        i += m ? m[0].length : 2;
      } else if (c === '\n') { endCommand(); i++; readHeredocs(); start = i; }
      else if (c === '&' && text[i - 1] === '>') { add(c); i++; } // 2>&1
      else if (/[;|&\r)}]/.test(c)) { endCommand(); i++; }
      else if (/\s/.test(c)) { endWord(); i++; }
      else { if (c === '>' && word && !/^\d+$|>$/.test(word)) endWord(); add(c); i++; }
    }
    endCommand();
  }

  function until(mark, from) {
    const at = text.indexOf(mark, from + 1);
    return at < 0 ? text.length : at + mark.length;
  }

  // A heredoc body is data, unless a shell or an interpreter on the same line reads it.
  function readHeredocs() {
    const pending = heredocs;
    heredocs = [];
    for (const { tag, from } of pending) {
      const first = i;
      let last = text.length;
      while (i < text.length) {
        const eol = text.indexOf('\n', i) < 0 ? text.length : text.indexOf('\n', i);
        const line = text.slice(i, eol).trimStart();
        if (line.startsWith(tag) && /^\s*([)"';]|$)/.test(line.slice(tag.length))) {
          last = i;
          i = eol - (line.length - tag.length);
          break;
        }
        i = eol + 1;
      }
      const body = text.slice(first, last);
      const reader = commands.slice(from).map(readsInput).find(Boolean);
      if (reader === 'shell') merge(readCommands(body));
      if (reader === 'code') code.push(body);
    }
  }

  function readsInput(words) {
    const at = words.findIndex((w) => !/^\w+=/.test(w) && !['sudo', 'env'].includes(w));
    const name = program(words[at] ?? '');
    const rest = words.slice(at + 1);
    if (!rest.some((w) => w === '-' || w === '-s') && !rest.every((w) => /^(-|\d*[<>])/.test(w))) return null; // it runs a script file
    return SHELLS.has(name) ? 'shell' : INTERPRETERS.has(name) ? 'code' : null;
  }

  function merge(inner) { commands.push(...inner.commands); code.push(...inner.code); }

  // bash -c "...", powershell "...", cmd /c "...", eval "...", node -e "..."
  function openStrings(words) {
    const at = words.findIndex((w) => SHELLS.has(program(w)) || /^(eval|iex|invoke-expression)$/i.test(w));
    // "bash notes.sh 'some text'" runs a file: its arguments are not commands.
    const file = at >= 0 && (/^(bash|sh|zsh)$/.test(program(words[at])) ? !words.some((w) => /^-\w*c$/.test(w)) : words.some((w) => /^-file$/i.test(w)));
    if (at >= 0 && !file) {
      const inner = /^(pwsh|powershell)$/.test(program(words[at])) || (powershell && !SHELLS.has(program(words[at])));
      for (const w of words.slice(at + 1)) if (/\s/.test(w)) merge(readCommands(w, inner));
    }
    const js = words.findIndex((w) => INTERPRETERS.has(program(w)));
    if (js >= 0 && words.slice(js + 1).some((w) => /^(-e|-p|-c|--eval|--print)$/.test(w))) code.push(words.slice(js + 1).join('\n'));
  }

  list(null);
  for (const [k, words] of [...commands].entries()) {
    openStrings(words);
    // echo "git push" | bash
    const reader = words.piped && commands[k + 1] && readsInput(commands[k + 1]);
    if (reader === 'shell') for (const w of words) if (/\s/.test(w)) merge(readCommands(w));
    if (reader === 'code') code.push(words.join('\n'));
  }
  return { commands, code };
}
